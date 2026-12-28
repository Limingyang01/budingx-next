import AppKit
import QuartzCore

// AX uses top-left coordinates measured from the primary display.
func targetScreen(_ bounds: CGRect, frames: [CGRect], previous: Int?) -> Int? {
    guard let primary = frames.first else { return nil }
    let rect = CGRect(x: bounds.minX, y: primary.maxY - bounds.maxY, width: bounds.width, height: bounds.height)
    var best: Int?
    var area: CGFloat = 0
    for (index, frame) in frames.enumerated() {
        let overlap = frame.intersection(rect)
        guard !overlap.isEmpty else { continue }
        let size = overlap.width * overlap.height
        if size > area || (size == area && index == previous) {
            area = size
            best = index
        }
    }
    return best
}

struct OverlayLease {
    private(set) var task = ""
    private(set) var generation = 0
    private(set) var seq = 0
    private(set) var active = false

    mutating func accept(_ op: String, task: String, generation: Int, seq: Int) -> Bool {
        guard UUID(uuidString: task) != nil, seq > 0 else { return false }
        if op == "overlayPrepare" {
            guard !active, generation > self.generation else { return false }
            self.task = task
            self.generation = generation
            active = true
        } else {
            guard task == self.task, generation == self.generation else { return false }
            if op == "overlayClose" && !active { return true }
            guard active, seq > self.seq else { return false }
            active = op != "overlayClose"
        }
        self.seq = seq
        return true
    }
}

@MainActor
private final class StopButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor
final class TaskOverlay: NSObject {
    private var lease = OverlayLease()
    private var panels = [NSPanel]()
    private var button: NSPanel?
    private var monitor: Any?
    private var previous: NSScreen?
    private var bounds: CGRect?
    private var state = "paused"
    private var theme = NSColor.systemTeal
    private(set) var stopped = false

    override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(render),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }

    func handle(_ op: String, _ params: [String: Any]) throws -> [String: Any] {
        guard !stopped, let task = anyString(params["taskId"]), let generation = anyInt(params["generation"]),
              let seq = anyInt(params["seq"]), lease.accept(op, task: task, generation: generation, seq: seq)
        else { throw fail("stopped", "失效的任务") }
        if op == "overlayClose" {
            close()
        } else if op == "overlayShow" {
            let rect = dict(params["bounds"])
            guard let x = anyDouble(rect["left"]), let y = anyDouble(rect["top"]),
                  let w = anyDouble(rect["width"]), let h = anyDouble(rect["height"]), w > 0, h > 0,
                  let value = anyString(params["state"]), ["observing", "acting", "paused"].contains(value)
            else { throw fail("invalid", "浮层参数无效") }
            bounds = CGRect(x: x, y: y, width: w, height: h)
            state = value
            if let accent = anyString(params["accent"]), accent.count == 7,
               let rgb = Int(accent.dropFirst(), radix: 16) {
                theme = NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                                blue: CGFloat(rgb & 255) / 255, alpha: 1)
            }
            render()
            if monitor == nil {
                monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
                    // Observe only hardware mouse presses. Do not read keyboard input.
                    guard event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) == 0 else { return }
                    MainActor.assumeIsolated { self?.stopTask(source: "takeover") }
                }
            }
            if value != "paused" && state == "paused" { throw fail("overlay", "目标屏幕不可用") }
            guard button?.isVisible == true else { throw fail("overlay", "停止按钮不可用") }
        }
        return actionContent()
    }

    func checkInput() throws {
        guard !stopped, lease.active, state == "acting", let button, button.isVisible, button.isOnActiveSpace
        else { throw fail("overlay", "操作已暂停") }
    }

    private func panel(_ frame: CGRect, interactive: Bool = false) -> NSPanel {
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.hasShadow = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = !interactive
        panel.becomesKeyOnlyIfNeeded = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
        panel.sharingType = .none
        panel.contentView?.wantsLayer = true
        panels.append(panel)
        return panel
    }

    @discardableResult
    func checkPoint(_ point: CGPoint) throws -> CGPoint {
        guard let primary = NSScreen.screens.first, let button else { throw fail("overlay", "停止按钮不可用") }
        let location = appKitPoint(point, primaryTop: primary.frame.maxY)
        if button.frame.contains(location) {
            throw fail("hit_stop", "目标位置被停止按钮遮挡")
        }
        return location
    }

    @objc private func render() {
        removePanels()
        let screens = NSScreen.screens
        guard lease.active, !stopped, let bounds, let primary = screens.first else { return }
        let index = targetScreen(bounds, frames: screens.map { $0.frame }, previous: previous.flatMap { screens.firstIndex(of: $0) })
        if index == nil { state = "paused" }
        let screen = index.map { screens[$0] } ?? primary
        previous = screen
        let paused = state == "paused"
        let color: NSColor = paused ? .systemGray : theme
        for display in screens {
            let edge = panel(display.frame)
            let layer = edge.contentView?.layer
            layer?.borderWidth = paused ? 2 : 6
            layer?.borderColor = color.cgColor
            layer?.opacity = 0.92
            if !paused && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                let pulse = CABasicAnimation(keyPath: "opacity")
                pulse.fromValue = 0.82
                pulse.toValue = 0.96
                pulse.duration = 1.1
                pulse.autoreverses = true
                pulse.repeatCount = .infinity
                layer?.add(pulse, forKey: "pulse")
            }
            edge.orderFrontRegardless()
        }
        let top = min(screen.visibleFrame.maxY, screen.frame.maxY - screen.safeAreaInsets.top)
        let rect = CGRect(x: screen.frame.midX - 158, y: top - 50, width: 316, height: 40)
        let capsule = panel(rect)
        capsule.contentView?.layer?.backgroundColor = NSColor(white: 0.09, alpha: 0.96).cgColor
        capsule.contentView?.layer?.cornerRadius = 20
        let message = paused ? "已暂停" : state == "acting" ? "正在操作你的电脑" : "正在观察你的电脑"
        let label = NSTextField(labelWithString: "●  budingx " + message)
        label.frame = CGRect(x: 14, y: 10, width: 226, height: 20)
        label.font = .systemFont(ofSize: 14, weight: .medium)
        label.textColor = .white
        capsule.contentView?.addSubview(label)
        capsule.orderFrontRegardless()
        let control = panel(CGRect(x: rect.maxX - 68, y: rect.minY + 5, width: 60, height: 30), interactive: true)
        let stop = StopButton(title: "停止", target: self, action: #selector(stopNow))
        stop.frame = CGRect(x: 0, y: 0, width: 60, height: 30)
        stop.bezelStyle = .rounded
        stop.keyEquivalent = ""
        stop.sendAction(on: .leftMouseDown)
        control.contentView?.addSubview(stop)
        control.orderFrontRegardless()
        button = control
    }

    @objc private func stopNow() { stopTask(source: "button") }

    private func stopTask(source: String) {
        guard !stopped, lease.active else { return }
        stopped = true
        close()
        writeFrame(["event": "stop", "taskId": lease.task, "generation": lease.generation,
                    "seq": lease.seq, "source": source])
        // Do not resume a suspended input routine or drain queued requests.
        exit(0)
    }

    private func removePanels() {
        for panel in panels { panel.close() }
        panels.removeAll()
        button = nil
    }

    func close() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        bounds = nil
        previous = nil
        removePanels()
    }
}
