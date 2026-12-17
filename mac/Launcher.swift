// Church Control.app launcher: a small menu-bar app that runs the Church Control server
// (bundled Node.js + server/ + web/ + audio engine) and opens the designer in the browser.
// The server keeps its data in ~/Library/Application Support/Church Control/.
import AppKit
import ServiceManagement

final class AppDelegate: NSObject, NSApplicationDelegate {
  private var statusItem: NSStatusItem!
  private var proc: Process?
  private var quitting = false
  private var restarts: [Date] = []
  private var emulate = UserDefaults.standard.bool(forKey: "emulate")
  private var openWhenReady = true
  private var stateItem: NSMenuItem!
  private var emulateItem: NSMenuItem!
  private var loginItem: NSMenuItem!

  private let res = Bundle.main.resourceURL!
  private var appDir: URL { res.appendingPathComponent("app") }
  private var nodeBin: URL { Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node") }
  private var support: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("Church Control")
  }
  private var dataDir: URL { support.appendingPathComponent(emulate ? "data-emulator" : "data") }
  private var logFile: URL {
    FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Church Control/runtime.log")
  }

  func applicationDidFinishLaunching(_ note: Notification) {
    if CommandLine.arguments.contains("--emulate") { emulate = true }
    buildMenu()
    start()
  }

  // Opening the app again (Dock, Finder, Spotlight) just opens the designer.
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    openDesigner(); return false
  }

  func applicationWillTerminate(_ note: Notification) { stop(wait: true) }

  // MARK: menu

  private func buildMenu() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let b = statusItem.button {
      if let img = NSImage(systemSymbolName: "slider.vertical.3", accessibilityDescription: "Church Control") {
        img.isTemplate = true; b.image = img
      } else { b.title = "CC" }
      b.toolTip = "Church Control"
    }
    let m = NSMenu()
    stateItem = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: ""); stateItem.isEnabled = false
    m.addItem(stateItem)
    m.addItem(.separator())
    m.addItem(item("Open Designer", #selector(openDesignerAction), "d"))
    m.addItem(item("Open Touch Panels…", #selector(openPanels), "p"))
    m.addItem(.separator())
    emulateItem = item("Emulator Mode (no devices needed)", #selector(toggleEmulate), "")
    m.addItem(emulateItem)
    loginItem = item("Start at Login", #selector(toggleLogin), "")
    m.addItem(loginItem)
    m.addItem(.separator())
    m.addItem(item("Show Data Folder", #selector(showData), ""))
    m.addItem(item("Show Log", #selector(showLog), "l"))
    m.addItem(item("Restart Server", #selector(restartServer), "r"))
    m.addItem(.separator())
    m.addItem(item("Quit Church Control", #selector(quit), "q"))
    statusItem.menu = m
    refreshChecks()
  }

  private func item(_ t: String, _ a: Selector, _ k: String) -> NSMenuItem {
    let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.target = self; return i
  }

  private func refreshChecks() {
    emulateItem.state = emulate ? .on : .off
    if #available(macOS 13.0, *) {
      loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
    } else { loginItem.isHidden = true }
  }

  private func setState(_ s: String) { DispatchQueue.main.async { self.stateItem.title = s } }

  // MARK: server

  private var port: Int {
    let cfg = dataDir.appendingPathComponent("config.json")
    if let d = try? Data(contentsOf: cfg),
       let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
       let c = j["control"] as? [String: Any], let p = c["httpPort"] as? Int { return p }
    return emulate ? 8088 : 8080
  }
  private var base: String { "http://localhost:\(port)" }

  private func start() {
    let fm = FileManager.default
    try? fm.createDirectory(at: dataDir, withIntermediateDirectories: true)
    try? fm.createDirectory(at: logFile.deletingLastPathComponent(), withIntermediateDirectories: true)
    if !fm.fileExists(atPath: logFile.path) { fm.createFile(atPath: logFile.path, contents: nil) }
    let out = try? FileHandle(forWritingTo: logFile)
    out?.seekToEndOfFile()

    let p = Process()
    p.executableURL = nodeBin
    p.arguments = ["server/index.js"] + (emulate ? ["--emulate"] : [])
    p.currentDirectoryURL = appDir
    var env = ProcessInfo.processInfo.environment
    env["CC_DATA"] = dataDir.path
    env["CC_APP"] = "1"
    env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
    p.environment = env
    p.standardOutput = out; p.standardError = out
    p.terminationHandler = { [weak self] t in DispatchQueue.main.async { self?.exited(t) } }
    do { try p.run() } catch {
      setState("Couldn't start: \(error.localizedDescription)"); return
    }
    proc = p
    setState(emulate ? "Starting emulator…" : "Starting…")
    waitUntilReady(tries: 120)
  }

  private func exited(_ t: Process) {
    guard t === proc else { return }
    proc = nil
    if quitting { return }
    // "Reboot" in the designer exits the server on purpose; restart it. Stop if it keeps crashing.
    let now = Date()
    restarts = restarts.filter { now.timeIntervalSince($0) < 60 } + [now]
    if restarts.count > 5 {
      setState("Server stopped (crashing). See Show Log.")
      return
    }
    setState("Restarting…")
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.start() }
  }

  private func stop(wait: Bool) {
    guard let p = proc, p.isRunning else { return }
    proc = nil
    p.terminate() // SIGTERM: the server stops the audio engine and saves
    if wait {
      let until = Date().addingTimeInterval(5)
      while p.isRunning && Date() < until { usleep(50_000) }
      if p.isRunning { kill(p.processIdentifier, SIGKILL) }
    }
  }

  private func waitUntilReady(tries: Int) {
    guard tries > 0, proc != nil else { return }
    var req = URLRequest(url: URL(string: "\(base)/api/info")!); req.timeoutInterval = 1
    URLSession.shared.dataTask(with: req) { [weak self] _, resp, _ in
      guard let self = self else { return }
      if (resp as? HTTPURLResponse)?.statusCode == 200 {
        DispatchQueue.main.async {
          self.setState((self.emulate ? "Emulator running · " : "Running · ") + "port \(self.port)")
          if self.openWhenReady { self.openWhenReady = false; self.openDesigner() }
        }
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.waitUntilReady(tries: tries - 1) }
      }
    }.resume()
  }

  // MARK: actions

  private func openDesigner() { NSWorkspace.shared.open(URL(string: "\(base)/designer/")!) }
  @objc private func openDesignerAction() { openDesigner() }
  @objc private func openPanels() { NSWorkspace.shared.open(URL(string: "\(base)/")!) }

  @objc private func toggleEmulate() {
    quitting = true; stop(wait: true); quitting = false
    emulate.toggle()
    UserDefaults.standard.set(emulate, forKey: "emulate")
    refreshChecks()
    openWhenReady = true; restarts = []
    start()
  }

  @objc private func restartServer() {
    quitting = true; stop(wait: true); quitting = false
    restarts = []; start()
  }

  @objc private func toggleLogin() {
    if #available(macOS 13.0, *) {
      do {
        if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() }
        else { try SMAppService.mainApp.register() }
      } catch {
        let a = NSAlert(); a.messageText = "Couldn't change Start at Login"
        a.informativeText = "\(error.localizedDescription)\n\nYou can add Church Control in System Settings → General → Login Items."
        a.runModal()
      }
      refreshChecks()
    }
  }

  @objc private func showData() { NSWorkspace.shared.activateFileViewerSelecting([dataDir]) }
  @objc private func showLog() { NSWorkspace.shared.open(logFile) }
  @objc private func quit() { quitting = true; stop(wait: true); NSApp.terminate(nil) }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
// A logout or `kill` sends SIGTERM: stop the server cleanly first.
signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termSource.setEventHandler { NSApp.terminate(nil) }
termSource.resume()
app.run()
