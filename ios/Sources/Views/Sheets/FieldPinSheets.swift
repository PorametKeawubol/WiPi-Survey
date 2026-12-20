import SwiftUI
import PhotosUI
import UIKit

// MARK: - Field Note Composer, Note Inspector & Manual AP Placement Sheets

struct AddFieldNoteSheet: View {
    let location: RoomPoint2D
    @ObservedObject var store: SurveyStore
    @Environment(\.dismiss) private var dismiss

    @State private var title: String = ""
    @State private var bodyText: String = ""
    @State private var category: FieldNoteCategory = .apPhoto
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var attachedImage: UIImage?

    var body: some View {
        NavigationStack {
            Form {
                Section("Pin Details") {
                    Picker("Category", selection: $category) {
                        ForEach(FieldNoteCategory.allCases) { cat in
                            Label(cat.rawValue, systemImage: cat.symbolName).tag(cat)
                        }
                    }
                    TextField("Title (e.g., Corridor AP-04 / Concrete Pillar)", text: $title)
                    TextField("Notes (optional)", text: $bodyText, axis: .vertical)
                        .lineLimit(3...6)
                }

                Section("Photo Attachment") {
                    PhotosPicker(selection: $selectedPhoto, matching: .images) {
                        Label(attachedImage == nil ? "Attach Photo from Library" : "Replace Photo", systemImage: "photo.on.rectangle")
                    }
                    .onChange(of: selectedPhoto) { _, item in
                        guard let item else { return }
                        Task {
                            if let data = try? await item.loadTransferable(type: Data.self),
                               let img = UIImage(data: data) {
                                attachedImage = img
                            }
                        }
                    }

                    if let img = attachedImage {
                        Image(uiImage: img)
                            .resizable()
                            .scaledToFit()
                            .frame(maxHeight: 220)
                            .cornerRadius(8)
                        Button(role: .destructive) {
                            attachedImage = nil
                            selectedPhoto = nil
                        } label: {
                            Label("Remove Photo", systemImage: "trash")
                        }
                    }
                }

                Section {
                    HStack {
                        Text("Map Coordinates").font(.caption).foregroundColor(.secondary)
                        Spacer()
                        Text(String(format: "(%.2f m, %.2f m)", location.x, location.z))
                            .font(.system(.caption, design: .monospaced))
                    }
                }
            }
            .navigationTitle("Add Field Note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        store.addFieldNote(
                            x: location.x,
                            z: location.z,
                            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
                            body: bodyText.trimmingCharacters(in: .whitespacesAndNewlines),
                            category: category,
                            photo: attachedImage
                        )
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }
}

struct FieldNoteInspectorSheet: View {
    let note: FieldNote
    @ObservedObject var store: SurveyStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let b64 = note.photoJpegBase64,
                   let data = Data(base64Encoded: b64),
                   let img = UIImage(data: data) {
                    Section {
                        Image(uiImage: img)
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: .infinity, maxHeight: 320)
                            .cornerRadius(8)
                    }
                }

                Section("Note") {
                    HStack {
                        Label(note.category.rawValue, systemImage: note.category.symbolName)
                            .font(.caption.weight(.semibold))
                            .foregroundColor(.secondary)
                        Spacer()
                        Text(DateFormatter.localizedString(from: Date(timeIntervalSince1970: note.createdAt), dateStyle: .short, timeStyle: .short))
                            .font(.caption2)
                            .foregroundColor(.secondary)
                    }
                    Text(note.title).font(.headline)
                    if !note.body.isEmpty {
                        Text(note.body).font(.subheadline)
                    }
                    HStack {
                        Text("Position").font(.caption).foregroundColor(.secondary)
                        Spacer()
                        Text(String(format: "(%.2f m, %.2f m)", note.x, note.z))
                            .font(.system(.caption, design: .monospaced))
                    }
                }

                Section {
                    Button(role: .destructive) {
                        store.deleteFieldNote(id: note.id)
                        dismiss()
                    } label: {
                        Label("Delete Note", systemImage: "trash")
                    }
                }
            }
            .navigationTitle("Field Note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}

struct AddManualAPSheet: View {
    let location: RoomPoint2D
    @ObservedObject var store: SurveyStore
    @Environment(\.dismiss) private var dismiss

    @State private var name: String = ""
    @State private var model: String = ""
    @State private var notes: String = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("Physical Access Point") {
                    TextField("AP Name (e.g., AP-FL2-01)", text: $name)
                    TextField("Model (e.g., CW9166I / U7 Pro)", text: $model)
                    TextField("Mounting / Notes (optional)", text: $notes, axis: .vertical)
                        .lineLimit(2...4)
                }
                Section {
                    HStack {
                        Text("Map Coordinates").font(.caption).foregroundColor(.secondary)
                        Spacer()
                        Text(String(format: "(%.2f m, %.2f m)", location.x, location.z))
                            .font(.system(.caption, design: .monospaced))
                    }
                }
            }
            .navigationTitle("Mark AP Location")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Place AP") {
                        store.addManualAP(
                            x: location.x,
                            z: location.z,
                            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                            model: model.trimmingCharacters(in: .whitespacesAndNewlines),
                            notes: notes.trimmingCharacters(in: .whitespacesAndNewlines)
                        )
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }
}
