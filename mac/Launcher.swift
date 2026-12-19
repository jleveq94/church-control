// Church Control.app: runs the Church Control server (bundled Node.js + server/ + web/ + audio engine)
// and shows the designer and touch panels in the app's own windows (no browser needed).
// Closing the windows keeps the server running in the menu bar, so tablets and touch panels keep working.
// The server keeps its data in ~/Library/Application Support/Church Control/.
import AppKit
import ServiceManagement
import WebKit

// MARK: - Web window

/// One app window showing a page served by the local server (the designer, or a touch panel).
final class WebWindow: NSWindowController, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
  let kind: String
  let webView: WKWebView
  var target: URL?
  private var titleObs: NSKeyValueObservation?
  private var retry: DispatchWorkItem?
  private var downloadDest: [ObjectIdentifier: URL] = [:]
  var onClose: ((WebWindow) -> Void)?
  var log: ((String) -> Void)?

  init(kind: String, title: String, config: WKWebViewConfiguration? = nil) {
    self.kind = kind
    let cfg = config ?? WebWindow.makeConfig()
    webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1400, height: 900), configuration: cfg)
    let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 900),
                       styleMask: [.titled, .closable, .miniaturizable, .resizable],
                       backing: .buffered, defer: false)
    win.title = title
    win.minSize = NSSize(width: 800, height: 500)
    win.collectionBehavior = [.fullScreenPrimary]
    win.tabbingMode = .disallowed
    win.contentView = webView
    win.center()
    win.setFrameAutosaveName("CC-\(kind)")
    super.init(window: win)
    win.delegate = self
    webView.uiDelegate = self
    webView.navigationDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.allowsMagnification = true
    if #available(macOS 13.3, *) { webView.isInspectable = true } // right-click → Inspect Element
    titleObs = webView.observe(\.title, options: [.new]) { [weak self] wv, _ in
      if let t = wv.title, !t.isEmpty { self?.window?.title = t }
    }
  }
  required init?(coder: NSCoder) { fatalError("not used") }

  static func makeConfig() -> WKWebViewConfiguration {
    let c = WKWebViewConfiguration()
    c.websiteDataStore = .default() // keeps the designer's drafts and settings between launches
    c.preferences.javaScriptCanOpenWindowsAutomatically = true
    c.mediaTypesRequiringUserActionForPlayback = []
    return c
  }

  /// Shows a "starting" page until the server answers, then loads `url`.
  func showStarting(_ message: String) {
    let html = """
    <!doctype html><meta charset="utf-8"><style>
    html,body{height:100%;margin:0;font:15px -apple-system,system-ui;background:#0f172a;color:#cbd5e1}
    body{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:14px;-webkit-user-select:none}
    .s{width:28px;height:28px;border:3px solid #334155;border-top-color:#f59e0b;border-radius:50%;animation:r 1s linear infinite}
    @keyframes r{to{transform:rotate(360deg)}} b{color:#fff;font-size:20px}</style>
    <div class="s"></div><b>Church Control</b><div>\(message)</div>
    """
    webView.loadHTMLString(html, baseURL: nil)
  }

  func load(_ url: URL) {
    target = url
    retry?.cancel()
    webView.load(URLRequest(url: url))
  }

  // MARK: navigation

  func webView(_ wv: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if action.shouldPerformDownload { decisionHandler(.download); return }
    if let url = action.request.url, let scheme = url.scheme?.lowercased() {
      let local = url.host == "localhost" || url.host == "127.0.0.1"
      if (scheme == "http" || scheme == "https") && !local {
        // other web sites open in the browser
        NSWorkspace.shared.open(url); decisionHandler(.cancel); return
      }
      if scheme == "mailto" || scheme == "tel" { NSWorkspace.shared.open(url); decisionHandler(.cancel); return }
    }
    decisionHandler(.allow)
  }

  func webView(_ wv: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
    if !response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") { decisionHandler(.download) }
    else { decisionHandler(.allow) }
  }

  func webView(_ wv: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  func webView(_ wv: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

  func webView(_ wv: WKWebView, didFinish nav: WKNavigation!) {
    if let u = wv.url, u.scheme != "about" { log?("window \(kind): loaded \(u.absoluteString)") }
  }

  // The server isn't answering (starting up or restarting): try again shortly.
  func webView(_ wv: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError error: Error) { failed(error) }
  func webView(_ wv: WKWebView, didFail nav: WKNavigation!, withError error: Error) { failed(error) }
  private func failed(_ error: Error) {
    let e = error as NSError
    if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
    if e.domain == "WebKitErrorDomain" && e.code == 102 { return } // frame load interrupted (a download)
    guard let url = target else { return }
    showStarting("Waiting for the server…")
    let w = DispatchWorkItem { [weak self] in self?.load(url) }
    retry = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: w)
  }

  func webViewWebContentProcessDidTerminate(_ wv: WKWebView) {
    log?("window \(kind): web content process ended, reloading")
    if let url = target { load(url) }
  }

  // Links with target=_blank and window.open(): a new app window for our own pages.
  func webView(_ wv: WKWebView, createWebViewWith config: WKWebViewConfiguration,
               for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    guard let url = action.request.url else { return nil }
    let local = url.host == "localhost" || url.host == "127.0.0.1"
    if !local { NSWorkspace.shared.open(url); return nil }
    let w = AppDelegate.shared.newWindow(kind: "page-\(url.path)", title: "Church Control", config: config)
    w.target = url
    return w.webView // WebKit loads the request into it
  }

  func webViewDidClose(_ wv: WKWebView) { window?.close() } // window.close()

  // MARK: JavaScript dialogs (alert, confirm, prompt)

  func webView(_ wv: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK")
    sheet(a) { _ in completionHandler() }
  }

  func webView(_ wv: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let a = NSAlert(); a.messageText = message
    a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
    sheet(a) { completionHandler($0 == .alertFirstButtonReturn) }
  }

  func webView(_ wv: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    let a = NSAlert(); a.messageText = prompt
    a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
    field.stringValue = defaultText ?? ""
    a.accessoryView = field
    a.window.initialFirstResponder = field
    sheet(a) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
  }

  private func sheet(_ a: NSAlert, _ done: @escaping (NSApplication.ModalResponse) -> Void) {
    if let w = window, w.isVisible { a.beginSheetModal(for: w, completionHandler: done) } else { done(a.runModal()) }
  }

  // MARK: files

  // <input type="file">: Open design…, Import blocks…
  func webView(_ wv: WKWebView, runOpenPanelWith params: WKOpenPanelParameters,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let p = NSOpenPanel()
    p.allowsMultipleSelection = params.allowsMultipleSelection
    p.canChooseDirectories = false
    p.canChooseFiles = true
    if let w = window { p.beginSheetModal(for: w) { completionHandler($0 == .OK ? p.urls : nil) } }
    else { completionHandler(p.runModal() == .OK ? p.urls : nil) }
  }

  // Downloads (Save design to file, exports): ask where to save.
  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                completionHandler: @escaping (URL?) -> Void) {
    let p = NSSavePanel()
    p.nameFieldStringValue = suggestedFilename
    p.directoryURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
    let finish: (NSApplication.ModalResponse) -> Void = { [weak self] r in
      guard r == .OK, let url = p.url else { completionHandler(nil); return }
      try? FileManager.default.removeItem(at: url) // the panel already asked about replacing it
      self?.downloadDest[ObjectIdentifier(download)] = url
      completionHandler(url)
    }
    if let w = window { p.beginSheetModal(for: w, completionHandler: finish) } else { finish(p.runModal()) }
  }

  func downloadDidFinish(_ download: WKDownload) {
    if let url = downloadDest.removeValue(forKey: ObjectIdentifier(download)) { log?("saved \(url.path)") }
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    downloadDest.removeValue(forKey: ObjectIdentifier(download))
    let a = NSAlert(); a.messageText = "Couldn't save the file"; a.informativeText = error.localizedDescription
    sheet(a) { _ in }
  }

  // MARK: window

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    guard kind == "designer" else { return true }
    // Unsaved changes are kept as a draft, so closing never loses them; just say so.
    webView.evaluateJavaScript("window.ccHasUnsavedChanges ? window.ccHasUnsavedChanges() : false") { [weak self] r, _ in
      guard let self = self else { return }
      if (r as? Bool) == true && !UserDefaults.standard.bool(forKey: "skipDraftNotice") {
        let a = NSAlert()
        a.messageText = "Close the designer?"
        a.informativeText = "Your changes aren't on the Core yet. They're kept as a draft and come back when you open the designer again. Use Save to Core & Run (F5) to run them."
        a.addButton(withTitle: "Close"); a.addButton(withTitle: "Cancel")
        a.showsSuppressionButton = true
        a.beginSheetModal(for: sender) { resp in
          if a.suppressionButton?.state == .on { UserDefaults.standard.set(true, forKey: "skipDraftNotice") }
          if resp == .alertFirstButtonReturn { sender.close() }
        }
      } else { sender.close() }
    }
    return false
  }

  func windowWillClose(_ note: Notification) {
    retry?.cancel()
    onClose?(self)
  }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
  static var shared: AppDelegate!
  private var statusItem: NSStatusItem!
  private var proc: Process?
  private var quitting = false
  private var restarts: [Date] = []
  private var emulate = UserDefaults.standard.bool(forKey: "emulate")
  private var ready = false
  private var launchedHidden = false
  private var stateItem: NSMenuItem!
  private var emulateItems: [NSMenuItem] = []
  private var loginItems: [NSMenuItem] = []
  private var windows: [WebWindow] = []
  private var logHandle: FileHandle?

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

  override init() { super.init(); AppDelegate.shared = self }

  func applicationWillFinishLaunching(_ note: Notification) {
    // Started at login (or with --background): run the server quietly in the menu bar, no window.
    let ev = NSAppleEventManager.shared().currentAppleEvent
    let atLogin = ev?.eventID == AEEventID(kAEOpenApplication) &&
      ev?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == OSType(keyAELaunchedAsLogInItem)
    launchedHidden = atLogin || CommandLine.arguments.contains("--background")
  }

  func applicationDidFinishLaunching(_ note: Notification) {
    if CommandLine.arguments.contains("--emulate") { emulate = true }
    openLog()
    buildMainMenu()
    buildStatusMenu()
    refreshChecks()
    if launchedHidden { NSApp.setActivationPolicy(.accessory) } else { showDesigner() }
    start()
  }

  // Clicking the Dock icon (or opening the app again) shows the designer.
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !hasVisibleWindows { showDesigner() }
    return true
  }

  // Closing the last window keeps the server running for the touch panels.
  func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }

  func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
    if quitting { return .terminateNow }
    // Logging out, restarting or shutting down: don't hold it up with a question.
    if NSAppleEventManager.shared().currentAppleEvent?.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason)) != nil {
      quitting = true; return .terminateNow
    }
    let a = NSAlert()
    a.messageText = "Quit Church Control?"
    a.informativeText = "The control system stops: touch panels, devices, logic and audio processing stop until you open Church Control again. To keep it running, just close the window."
    a.addButton(withTitle: "Quit"); a.addButton(withTitle: "Cancel")
    if NSApp.activationPolicy() == .regular, let w = NSApp.keyWindow ?? windows.first?.window, w.isVisible {
      a.beginSheetModal(for: w) { r in
        if r == .alertFirstButtonReturn { self.quitting = true; NSApp.reply(toApplicationShouldTerminate: true) }
        else { NSApp.reply(toApplicationShouldTerminate: false) }
      }
      return .terminateLater
    }
    if a.runModal() == .alertFirstButtonReturn { quitting = true; return .terminateNow }
    return .terminateCancel
  }

  func applicationWillTerminate(_ note: Notification) { quitting = true; stop(wait: true) }

  func quitNow() { quitting = true; NSApp.terminate(nil) }

  // MARK: windows

  @discardableResult
  func newWindow(kind: String, title: String, config: WKWebViewConfiguration? = nil) -> WebWindow {
    let w = WebWindow(kind: kind, title: title, config: config)
    w.log = { [weak self] in self?.log($0) }
    w.onClose = { [weak self] closed in
      guard let self = self else { return }
      self.windows.removeAll { $0 === closed }
      if self.windows.isEmpty { self.wentToBackground() }
    }
    windows.append(w)
    NSApp.setActivationPolicy(.regular)
    w.showWindow(nil)
    NSApp.activate(ignoringOtherApps: true)
    return w
  }

  private func openPage(kind: String, title: String, path: String) {
    if let w = windows.first(where: { $0.kind == kind }) {
      w.showWindow(nil); NSApp.setActivationPolicy(.regular); NSApp.activate(ignoringOtherApps: true); return
    }
    let w = newWindow(kind: kind, title: title)
    let url = URL(string: "\(base)\(path)")!
    if ready { w.load(url) } else { w.showStarting(emulate ? "Starting the emulator…" : "Starting…"); pending.append((w, url)) }
  }
  private var pending: [(WebWindow, URL)] = []

  private func showDesigner() { openPage(kind: "designer", title: "Church Control · Designer", path: "/designer/") }

  private func wentToBackground() {
    NSApp.setActivationPolicy(.accessory) // no Dock icon; the menu bar icon stays
    if !UserDefaults.standard.bool(forKey: "toldAboutMenuBar") {
      UserDefaults.standard.set(true, forKey: "toldAboutMenuBar")
      let a = NSAlert()
      a.messageText = "Church Control is still running"
      a.informativeText = "Touch panels, devices and audio keep working. Open the designer again from the Church Control icon in the menu bar (top right of the screen), or quit from there."
      a.addButton(withTitle: "OK")
      NSApp.activate(ignoringOtherApps: true)
      a.runModal()
    }
  }

  // MARK: menus

  private func item(_ t: String, _ a: Selector?, _ k: String = "", _ mods: NSEvent.ModifierFlags = .command,
                    target: AnyObject? = nil) -> NSMenuItem {
    let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
    i.keyEquivalentModifierMask = mods
    i.target = target
    return i
  }

  // The Mac menu bar while the app is in front. The designer's own shortcuts (⌘S, ⌘O, ⌘Z, ⌘C…) reach
  // the page first; the Edit menu items work in text fields and when the page doesn't use the key.
  private func buildMainMenu() {
    let main = NSMenu()

    let appM = NSMenu()
    appM.addItem(item("About Church Control", #selector(NSApplication.orderFrontStandardAboutPanel(_:))))
    appM.addItem(.separator())
    let em = item("Emulator Mode (no devices needed)", #selector(toggleEmulate), target: self); emulateItems.append(em); appM.addItem(em)
    let li = item("Start at Login", #selector(toggleLogin), target: self); loginItems.append(li); appM.addItem(li)
    appM.addItem(.separator())
    let services = NSMenu(); let si = item("Services", nil); si.submenu = services; NSApp.servicesMenu = services
    appM.addItem(si)
    appM.addItem(.separator())
    appM.addItem(item("Hide Church Control", #selector(NSApplication.hide(_:)), "h"))
    appM.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
    appM.addItem(item("Show All", #selector(NSApplication.unhideAllApplications(_:))))
    appM.addItem(.separator())
    appM.addItem(item("Quit Church Control", #selector(NSApplication.terminate(_:)), "q"))
    add(main, "Church Control", appM)

    let fileM = NSMenu()
    fileM.addItem(item("Designer", #selector(openDesignerAction), "1", target: self))
    fileM.addItem(item("Touch Panels", #selector(openPanels), "2", target: self))
    fileM.addItem(item("Open in Browser", #selector(openInBrowser), "b", [.command, .shift], target: self))
    fileM.addItem(.separator())
    fileM.addItem(item("Show Data Folder", #selector(showData), target: self))
    fileM.addItem(item("Show Log", #selector(showLog), "l", [.command, .shift], target: self))
    fileM.addItem(item("Restart Server", #selector(restartServer), target: self))
    fileM.addItem(.separator())
    fileM.addItem(item("Close Window", #selector(NSWindow.performClose(_:)), "w"))
    add(main, "File", fileM)

    let editM = NSMenu()
    editM.addItem(item("Undo", Selector(("undo:")), "z"))
    editM.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
    editM.addItem(.separator())
    editM.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
    editM.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
    editM.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
    editM.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))
    add(main, "Edit", editM)

    let viewM = NSMenu()
    viewM.addItem(item("Reload", #selector(reloadPage), "r", target: self))
    viewM.addItem(.separator())
    viewM.addItem(item("Actual Size", #selector(zoomReset), "0", target: self))
    viewM.addItem(item("Zoom In", #selector(zoomIn), "+", target: self))
    viewM.addItem(item("Zoom Out", #selector(zoomOut), "-", target: self))
    viewM.addItem(.separator())
    viewM.addItem(item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
    add(main, "View", viewM)

    let winM = NSMenu()
    winM.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
    winM.addItem(item("Zoom", #selector(NSWindow.performZoom(_:))))
    winM.addItem(.separator())
    winM.addItem(item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))))
    add(main, "Window", winM)
    NSApp.windowsMenu = winM

    let helpM = NSMenu()
    helpM.addItem(item("Church Control Help", #selector(openHelp), target: self))
    add(main, "Help", helpM)
    NSApp.helpMenu = helpM

    NSApp.mainMenu = main
  }

  private func add(_ main: NSMenu, _ title: String, _ sub: NSMenu) {
    sub.title = title
    let i = NSMenuItem(title: title, action: nil, keyEquivalent: ""); i.submenu = sub; main.addItem(i)
  }

  // The menu bar icon: always there, also when no window is open.
  private func buildStatusMenu() {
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
    m.addItem(item("Open Designer", #selector(openDesignerAction), target: self))
    m.addItem(item("Open Touch Panels", #selector(openPanels), target: self))
    m.addItem(item("Open in Browser", #selector(openInBrowser), target: self))
    m.addItem(.separator())
    let em = item("Emulator Mode (no devices needed)", #selector(toggleEmulate), target: self); emulateItems.append(em); m.addItem(em)
    let li = item("Start at Login", #selector(toggleLogin), target: self); loginItems.append(li); m.addItem(li)
    m.addItem(.separator())
    m.addItem(item("Show Data Folder", #selector(showData), target: self))
    m.addItem(item("Show Log", #selector(showLog), target: self))
    m.addItem(item("Restart Server", #selector(restartServer), target: self))
    m.addItem(.separator())
    m.addItem(item("Quit Church Control", #selector(NSApplication.terminate(_:)), target: NSApp))
    statusItem.menu = m
  }

  private func refreshChecks() {
    for i in emulateItems { i.state = emulate ? .on : .off }
    if #available(macOS 13.0, *) {
      let on = SMAppService.mainApp.status == .enabled
      for i in loginItems { i.state = on ? .on : .off }
    } else { for i in loginItems { i.isHidden = true } }
  }

  func validateMenuItem(_ item: NSMenuItem) -> Bool {
    switch item.action {
    case #selector(reloadPage), #selector(zoomIn), #selector(zoomOut), #selector(zoomReset): return frontWeb != nil
    default: return true
    }
  }

  private func setState(_ s: String) { DispatchQueue.main.async { self.stateItem.title = s } }

  // MARK: log

  private func openLog() {
    let fm = FileManager.default
    try? fm.createDirectory(at: logFile.deletingLastPathComponent(), withIntermediateDirectories: true)
    if !fm.fileExists(atPath: logFile.path) { fm.createFile(atPath: logFile.path, contents: nil) }
    logHandle = try? FileHandle(forWritingTo: logFile)
    logHandle?.seekToEndOfFile()
  }

  func log(_ s: String) {
    let f = ISO8601DateFormatter()
    logHandle?.seekToEndOfFile()
    logHandle?.write("\(f.string(from: Date())) [app] \(s)\n".data(using: .utf8)!)
  }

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
    try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
    ready = false
    let p = Process()
    p.executableURL = nodeBin
    p.arguments = ["server/index.js"] + (emulate ? ["--emulate"] : [])
    p.currentDirectoryURL = appDir
    var env = ProcessInfo.processInfo.environment
    env["CC_DATA"] = dataDir.path
    env["CC_APP"] = "1"
    env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
    p.environment = env
    p.standardOutput = logHandle; p.standardError = logHandle
    p.terminationHandler = { [weak self] t in DispatchQueue.main.async { self?.exited(t) } }
    do { try p.run() } catch {
      setState("Couldn't start: \(error.localizedDescription)")
      for w in windows { w.showStarting("The server couldn't start: \(error.localizedDescription). See File → Show Log.") }
      return
    }
    proc = p
    setState(emulate ? "Starting emulator…" : "Starting…")
    waitUntilReady(tries: 120)
  }

  private func exited(_ t: Process) {
    guard t === proc else { return }
    proc = nil; ready = false
    if quitting { return }
    // "Reboot" in the designer exits the server on purpose; restart it. Stop if it keeps crashing.
    let now = Date()
    restarts = restarts.filter { now.timeIntervalSince($0) < 60 } + [now]
    if restarts.count > 5 {
      setState("Server stopped (crashing). See Show Log.")
      for w in windows { w.showStarting("The server keeps stopping. See File → Show Log, then File → Restart Server.") }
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
          self.ready = true
          self.setState((self.emulate ? "Emulator running · " : "Running · ") + "port \(self.port)")
          self.log("server ready on port \(self.port)")
          let p = self.pending; self.pending = []
          for (w, url) in p where self.windows.contains(where: { $0 === w }) { w.load(url) }
        }
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.waitUntilReady(tries: tries - 1) }
      }
    }.resume()
  }

  // MARK: actions

  private var frontWeb: WebWindow? {
    windows.first { $0.window === NSApp.keyWindow } ?? windows.first { $0.window?.isVisible == true }
  }

  @objc private func openDesignerAction() { showDesigner() }
  @objc private func openPanels() { openPage(kind: "panels", title: "Church Control · Touch Panels", path: "/") }
  @objc private func openInBrowser() {
    let path = frontWeb?.webView.url.flatMap { $0.host == "localhost" ? $0.path : nil } ?? "/designer/"
    NSWorkspace.shared.open(URL(string: "\(base)\(path)")!)
  }
  @objc private func openHelp() { NSWorkspace.shared.open(URL(string: "https://github.com/jleveq94/church-control#readme")!) }

  @objc private func reloadPage() { frontWeb?.webView.reload() }
  @objc private func zoomIn() { if let w = frontWeb?.webView { w.pageZoom = min(3, w.pageZoom + 0.1) } }
  @objc private func zoomOut() { if let w = frontWeb?.webView { w.pageZoom = max(0.5, w.pageZoom - 0.1) } }
  @objc private func zoomReset() { frontWeb?.webView.pageZoom = 1 }

  @objc private func toggleEmulate() {
    quitting = true; stop(wait: true); quitting = false
    emulate.toggle()
    UserDefaults.standard.set(emulate, forKey: "emulate")
    refreshChecks()
    restarts = []
    // the emulator runs on its own port: point the open windows at it
    for w in windows {
      let path = w.webView.url.flatMap { $0.host == "localhost" ? $0.path : nil } ?? "/designer/"
      w.showStarting(emulate ? "Starting the emulator…" : "Starting…")
      pending.append((w, URL(string: "\(base)\(path)")!))
    }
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
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
// A logout or `kill` sends SIGTERM: stop the server cleanly first (no "Quit?" question).
signal(SIGTERM, SIG_IGN)
let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termSource.setEventHandler { delegate.quitNow() }
termSource.resume()
app.run()
