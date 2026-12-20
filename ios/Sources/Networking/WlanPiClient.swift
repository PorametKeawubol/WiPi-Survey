import Foundation
import Network
import CryptoKit

private final class ProbeTrust: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust, let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else { return completionHandler(.performDefaultHandling, nil) }
        // This installation uses a self-signed certificate, verified directly on the Pi.
        let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
        if space.port == 8090 && digest == "99703a28c4cedc1656ce18c3147916078b2d461f2022eca166287fd219472fa8" {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.performDefaultHandling, nil)
        }
    }
}

// MARK: - WLAN Pi Probe Client + Bonjour Discovery + Demo Mode

@MainActor
final class WlanPiClient: ObservableObject {
    @Published var hostAddress: String {
        didSet {
            guard oldValue != hostAddress else { return }
            UserDefaults.standard.set(hostAddress, forKey: "wlanpi_host")
            clearSession()
        }
    }
    @Published var isDemoMode: Bool = false {
        didSet {
            UserDefaults.standard.set(isDemoMode, forKey: "wlanpi_demo_mode")
            if isDemoMode {
                clearSession()
                isConnected = true
                lastError = nil
                latencyMs = 12
                demoScanCounter += 1
                latestScan = DemoSurveyFactory.generateLiveScan(scanId: demoScanCounter)
            } else {
                isConnected = false
                latestScan = nil
            }
        }
    }
    @Published var isConnected: Bool = false
    @Published var isAutoSearching: Bool = false
    @Published var latestScan: ScanPayload?
    @Published var lastError: String?
    @Published var latencyMs: Int = 0
    @Published var discoveredHosts: [String] = []
    @Published var syncStatus: String?
    @Published var isSyncing: Bool = false
    @Published var remoteSurveys: [RemoteSurveyMeta] = []

    private var pollTask: Task<Void, Never>?
    private var browser: NWBrowser?
    @Published private(set) var signedIn = false
    @Published private(set) var canCollect = false
    @Published private(set) var scanning: Bool?
    @Published private(set) var monitorActive = false
    @Published private(set) var radioMode: String?
    @Published private(set) var changingRadio = false
    private struct Account: Decodable { let role: String }
    @Published private(set) var canSyncClock = false
    @Published private(set) var clockMismatch = false
    @Published private(set) var fieldClock = false
    private struct Health: Decodable {
        let mode: String?
        let scanning: Bool
        let monitor_active: Bool
        let server_time: Double?
        let field_clock: Bool?
    }
    @Published var project = UserDefaults.standard.string(forKey: "survey_project") ?? "WiPi Survey"
    @Published var site = UserDefaults.standard.string(forKey: "survey_site") ?? "Main site"
    @Published var building = UserDefaults.standard.string(forKey: "survey_building") ?? "Main building"
    @Published var floor = UserDefaults.standard.string(forKey: "survey_floor") ?? "Level 1"
    private var session = WlanPiClient.makeSession()
    private static func makeSession() -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 90
        return URLSession(configuration: cfg, delegate: ProbeTrust(), delegateQueue: nil)
    }
    private var demoScanCounter: Int = 1000

    static let presetHosts: [(label: String, host: String)] = [
        ("WiPi Survey LAN", "192.168.200.10:8090"),
        ("Bluetooth PAN (Wireless)", "10.43.0.1:8090"),
        ("mDNS Auto", "wlanpi-9a0.local:8090"),
        ("iPad LAN Direct", "10.42.0.1:8090"),
        ("USB-C OTG", "198.18.42.1:8090"),
        ("PC ICS LAN", "192.168.137.169:8090")
    ]

    init() {
        self.hostAddress = UserDefaults.standard.string(forKey: "wlanpi_host") ?? Self.presetHosts[0].host
        let savedDemo = UserDefaults.standard.bool(forKey: "wlanpi_demo_mode")
        if savedDemo {
            self.isDemoMode = true
        }

        startBonjourDiscovery()
        startPolling()
    }

    deinit {
        pollTask?.cancel()
        browser?.cancel()
        session.invalidateAndCancel()
    }

    private func clearSession() {
        session.invalidateAndCancel()
        session = Self.makeSession()
        signedIn = false
        canCollect = false
        canSyncClock = false
        clockMismatch = false
        fieldClock = false
        scanning = nil
        monitorActive = false
        radioMode = nil
        isConnected = false
        latestScan = nil
        remoteSurveys = []
        lastError = nil
        syncStatus = nil
    }

    private func endpoint(_ host: String, _ path: String) throws -> URL {
        let raw = host.trimmingCharacters(in: .whitespacesAndNewlines)
        let address = raw.contains("://") ? raw : "https://" + raw
        guard var parts = URLComponents(string: address), parts.host?.isEmpty == false,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/", ["http", "https"].contains(parts.scheme ?? "") else { throw URLError(.badURL) }
        parts.scheme = "https"
        parts.path = "/api/" + path
        guard let url = parts.url else { throw URLError(.badURL) }
        return url
    }

    private func request(_ path: String, method: String = "GET", body: Data? = nil, revision: Int? = nil, approvedMode: String? = nil) async throws -> Data {
        guard signedIn || path == "login" else { throw ProbeError("Sign in to WiPi Survey first.") }
        var url = try endpoint(hostAddress, path)
        if let revision { url.append(queryItems: [URLQueryItem(name: "revision", value: String(revision))]) }
        if let approvedMode {
            url.append(queryItems: [URLQueryItem(name: "approved", value: "true"),
                                    URLQueryItem(name: "expected_mode", value: approvedMode)])
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: path == "scan" ? 5 : 60)
        req.httpMethod = method
        req.setValue("1", forHTTPHeaderField: "X-WiPi")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = body
        let active = session
        let (data, response) = try await active.data(for: req)
        guard active === session else { throw CancellationError() }
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { clearSession() }
        guard (200...299).contains(code) else {
            let detail = try? JSONDecoder().decode([String: String].self, from: data)
            throw ProbeError(detail?["detail"] ?? "WiPi HTTP \(code). Check the survey fields and floor plan.")
        }
        return data
    }

    func signIn(username: String, password: String) async {
        isDemoMode = false
        clearSession()
        do {
            let credentials = try JSONEncoder().encode(["username": username, "password": password])
            let data = try await request("login", method: "POST", body: credentials)
            let account = try JSONDecoder().decode(Account.self, from: data)
            canCollect = ["admin", "surveyor"].contains(account.role)
            canSyncClock = account.role == "admin"
            signedIn = true
            await refreshRadios()
            await fetchRemoteSurveys()
        } catch { lastError = error.localizedDescription }
    }

    private func applyHealth(_ data: Data) throws {
        let health = try JSONDecoder().decode(Health.self, from: data)
        scanning = health.scanning
        radioMode = health.mode
        clockMismatch = health.server_time.map { abs(Date().timeIntervalSince1970 - $0) > 300 } ?? false
        fieldClock = health.field_clock == true
        monitorActive = health.monitor_active
        if !health.scanning {
            latestScan = nil
            isConnected = false
        }
        lastError = nil
    }

    func refreshRadios() async {
        guard signedIn, !changingRadio else { return }
        do {
            let data = try await request("health")
            if !changingRadio { try applyHealth(data) }
        } catch {
            scanning = nil
            isConnected = false
            latestScan = nil
            lastError = error.localizedDescription
        }
    }

    func syncSurveyTime() async {
        guard signedIn, canSyncClock, scanning == false, !changingRadio else { return }
        changingRadio = true
        defer { changingRadio = false }
        do {
            let body = try JSONEncoder().encode(["unix": Date().timeIntervalSince1970])
            let data = try await request("clock", method: "POST", body: body)
            try applyHealth(data)
        } catch { lastError = error.localizedDescription }
    }

    func setCollection(_ enabled: Bool, approvedMode: String? = nil) async {
        guard signedIn, canCollect, !changingRadio else { return }
        if enabled && (approvedMode == nil || approvedMode != radioMode) {
            lastError = "Check the collection mode on the Pi and confirm again."
            return
        }
        changingRadio = true
        latestScan = nil
        defer { changingRadio = false }
        do {
            let data = try await request(enabled ? "radios/start" : "radios/stop", method: "POST", approvedMode: enabled ? approvedMode : nil)
            try applyHealth(data)
        } catch {
            scanning = nil
            lastError = error.localizedDescription
        }
    }

    func signOut() async {
        let active = session
        _ = try? await request("logout", method: "POST")
        if active === session { clearSession() }
    }

    func startBonjourDiscovery() {
        let params = NWParameters()
        params.includePeerToPeer = true
        let b = NWBrowser(for: .bonjour(type: "_wifisurvey._tcp", domain: nil), using: params)
        b.browseResultsChangedHandler = { [weak self] results, _ in
            var found: [String] = []
            for res in results {
                if case let .service(name, _, _, _) = res.endpoint { found.append(name) }
            }
            Task { @MainActor [weak self] in self?.discoveredHosts = found }
        }
        b.start(queue: DispatchQueue.global(qos: .utility))
        self.browser = b
    }

    func startPolling() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self = self else { return }
                if self.isDemoMode {
                    self.demoScanCounter += 1
                    self.latestScan = DemoSurveyFactory.generateLiveScan(scanId: self.demoScanCounter)
                    self.isConnected = true
                    self.latencyMs = Int.random(in: 8...18)
                    self.lastError = nil
                } else if self.signedIn && !self.isSyncing && !self.changingRadio {
                    if self.scanning == true { await self.fetchScanOnce() }
                    else { await self.refreshRadios() }
                }
                try? await Task.sleep(nanoseconds: self.signedIn && self.scanning != true ? 4_000_000_000 : 1_200_000_000)
            }
        }
    }

    func fetchScanOnce() async {
        guard signedIn, !isDemoMode else { return }
        let start = Date()
        let active = session
        do {
            let data = try await request("scan")
            guard scanning == true, !changingRadio else { return }
            var scan = try JSONDecoder().decode(ScanPayload.self, from: data)
            scan.receivedAt = start
            guard scan.isFresh else { throw ProbeError("Waiting for a fresh scan.") }
            latestScan = scan
            monitorActive = scan.monitor?.active == true
            isConnected = true
            lastError = nil
            latencyMs = Int(Date().timeIntervalSince(start) * 1000)
        } catch {
            guard active === session || !signedIn && !isDemoMode else { return }
            latestScan = nil
            isConnected = false
            await refreshRadios()
            if scanning != false { lastError = error.localizedDescription }
        }
    }

    func autoFindProbe() {
        guard !isAutoSearching else { return }
        isAutoSearching = true
        let original = hostAddress
        Task {
            defer { isAutoSearching = false }
            for host in [original] + Self.presetHosts.map(\.host) where hostAddress == original {
                guard let url = try? endpoint(host, "session"),
                      let (data, response) = try? await session.data(from: url),
                      (response as? HTTPURLResponse)?.statusCode == 200,
                      (try? JSONDecoder().decode(Discovery.self, from: data)) != nil else { continue }
                guard hostAddress == original else { return }
                isDemoMode = false
                hostAddress = host
                syncStatus = "Found \(host)"
                return
            }
            syncStatus = "Probe not found"
        }
    }

    private struct Discovery: Decodable { let setup: Bool }

    @discardableResult
    func uploadSurvey(_ payload: SurveySessionExport) async -> Bool {
        guard signedIn, !isDemoMode else { syncStatus = "Sign in to publish a survey."; return false }
        guard !isSyncing else { return false }
        isSyncing = true
        defer { isSyncing = false }
        do {
            for (key, value) in ["project":project, "site":site, "building":building, "floor":floor] {
                UserDefaults.standard.set(value, forKey: "survey_" + key)
            }
            let data = try payload.webSnapshot(project: project, site: site, building: building, floor: floor)
            syncStatus = "Publishing \(payload.name)…"
            _ = try await request("surveys", method: "POST", body: data)
            syncStatus = "Published \(payload.name) as a new survey."
            await fetchRemoteSurveys()
            return true
        } catch { syncStatus = error.localizedDescription; return false }
    }

    struct RemoteSurveyMeta: Codable, Identifiable {
        let revision: Int
        let id: String
        let name: String
        let createdAt: String?
        let pointCount: Int
        let wallCount: Int

        enum CodingKeys: String, CodingKey {
            case id, name, revision
            case createdAt = "created_at"
            case pointCount = "point_count"
            case wallCount = "wall_count"
        }
    }

    private struct RemoteSurveyListWrapper: Codable {
        let surveys: [RemoteSurveyMeta]
    }

    func fetchRemoteSurveys() async {
        guard signedIn else { return }
        do {
            let data = try await request("surveys")
            remoteSurveys = try JSONDecoder().decode(RemoteSurveyListWrapper.self, from: data).surveys
        } catch { syncStatus = error.localizedDescription }
    }

    func downloadRemoteSurvey(id: String) async -> SurveySessionExport? {
        guard signedIn, !isSyncing else { return nil }
        isSyncing = true
        defer { isSyncing = false }
        do {
            let data = try await request("surveys/\(id)")
            return try SurveySessionExport.fromWeb(data)
        } catch { syncStatus = error.localizedDescription; return nil }
    }

    func deleteRemoteSurvey(id: String) async {
        guard let item = remoteSurveys.first(where: { $0.id == id }) else { return }
        do {
            _ = try await request("surveys/\(id)", method: "DELETE", revision: item.revision)
            await fetchRemoteSurveys()
        } catch { syncStatus = error.localizedDescription }
    }
}

struct ProbeError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
