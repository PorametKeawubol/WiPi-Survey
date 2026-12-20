import Foundation
import SwiftUI

@main
struct SurveyCompletenessChecks {
    static func main() {
        func reading(_ x: Double, _ z: Double = 0.25) -> SurveyPoint {
            SurveyPoint(id: UUID(), timestamp: 1, x: x, y: 0, z: z, headingRad: 0, scanId: 1, aps: [])
        }
        func wall(_ x: Double, _ z: Double = 0) -> RoomSurfaceSegment {
            RoomSurfaceSegment(kind: "wall", x1: x, z1: z, x2: x, z2: 0.5, yMin: 0, yMax: 3)
        }
        func floor(_ w: Double, _ h: Double) -> [[RoomPoint2D]] {
            [[.init(x: 0, z: 0), .init(x: w, z: 0), .init(x: w, z: h), .init(x: 0, z: h)]]
        }
        func grid(_ points: [SurveyPoint], walls: [RoomSurfaceSegment] = [], radius: Double = 2,
                  floors: [[RoomPoint2D]] = [], rotation: Double = 0,
                  calibration: FloorplanCalibration? = nil) -> SurveyCompleteness? {
            SurveyCompleteness(points: points, walls: walls, floors: floors, calibration: calibration,
                               rotationDeg: rotation, radius: radius)
        }

        let plan = floor(3, 0.5), first = reading(0.25)
        precondition(grid([first]) == nil)
        precondition(grid([first], walls: [wall(0)]) == nil)
        precondition(grid([first], floors: plan, calibration: .empty) == nil)
        let empty = grid([], floors: plan)!
        precondition(empty.percent == 0 && empty.unvisitedArea == 1.5)
        let gaps = grid([first, first], floors: plan)!
        precondition(gaps.percent == 83 && gaps.unvisitedArea == 0.25)
        precondition(gaps.gapPath.contains(.init(x: 0.95, y: 0.5)))
        precondition(!gaps.gapPath.contains(.init(x: 0.75, y: 0.5)))
        precondition(grid([first], radius: 1, floors: plan)!.percent == 50)
        precondition(grid([first], radius: 1, floors: floor(2, 2))!.percent == 37)
        precondition(grid([first], floors: plan, rotation: 90)!.percent == 83)
        let done = grid([first], radius: 3, floors: plan)!
        precondition(done.percent == 100 && done.unvisitedArea == 0 && done.gapPath.isEmpty)

        // A wall endpoint blocks; the endpoints of the line of sight do not.
        precondition(grid([first], walls: [wall(1, 0.25)], floors: plan)!.percent == 33)
        precondition(grid([first], walls: [wall(0.25)], floors: plan)!.percent == 83)
        precondition(grid([first], walls: [wall(0.75)], floors: plan)!.percent == 33)
        precondition(grid([first, reading(2.75)], walls: [wall(1)], floors: plan)!.percent == 100)
        precondition(grid([first], walls: [wall(0), wall(3)])!.percent == 83)
        let along = RoomSurfaceSegment(kind: "wall", x1: 1, z1: 0.25, x2: 2, z2: 0.25, yMin: 0, yMax: 3)
        precondition(grid([first], walls: [along], floors: plan)!.percent == 83)

        let fractional = grid([reading(0.22, 0.2)], radius: 1, floors: floor(2.2, 0.4))!
        precondition(fractional.percent == 60 && abs(fractional.unvisitedArea - 0.352) < 1e-9)
        let long = grid([reading(0.5)], floors: floor(200, 0.5))!
        precondition(long.percent == 1 && long.unvisitedArea == 98.5)
        let almost = grid((0...49).map { reading(Double($0) * 2 + 0.25) }, radius: 1, floors: floor(100, 0.5))!
        precondition(almost.percent == 99 && almost.unvisitedArea == 0.25)

        let cal = FloorplanCalibration(imgWidth: 300, imgHeight: 50, scalePxPerMeter: 100,
                                       rotationRad: .pi / 2, offsetPxX: 100, offsetPxY: 50, isCalibrated: true)
        let aligned = grid([reading(-0.25, 0.75)], calibration: cal)!
        precondition(aligned.percent == 83 && aligned.gapPath.contains(.init(x: 0.95, y: 0.5)))
        let rotated = grid([reading(0.2, 0.22)], radius: 1, floors: floor(0.4, 2.2), rotation: 90)!
        precondition(rotated.percent == 60 && rotated.gapPath.contains(.init(x: 0.1, y: 0.5)))
        print("Survey completeness checks passed")
    }
}
