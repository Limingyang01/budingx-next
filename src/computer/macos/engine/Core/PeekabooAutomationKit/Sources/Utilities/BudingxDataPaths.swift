import Foundation

// Budingx local addition: keep helper-owned runtime files inside the host-provided
// private data directory instead of the upstream ~/.peekaboo location.
enum BudingxComputerDataPaths {
    static var root: URL {
        if let raw = ProcessInfo.processInfo.environment["BUDINGX_COMPUTER_DATA_DIR"],
           raw.hasPrefix("/")
        {
            return URL(fileURLWithPath: raw, isDirectory: true)
        }
        return FileManager.default.temporaryDirectory
            .appendingPathComponent("budingx-computer", isDirectory: true)
    }

    static var snapshots: URL {
        self.root.appendingPathComponent("snapshots", isDirectory: true)
    }

    static var lane: URL {
        self.root.appendingPathComponent("lane", isDirectory: true)
    }
}
