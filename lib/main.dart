import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show LogicalKeyboardKey, SystemNavigator, rootBundle;
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import 'updater.dart';

/// The official GIMIS login page. The user logs in here exactly as on the website;
/// the app never sees or stores the password.
const String kLoginUrl = 'https://gimis.gpsa.go.tz/login';
const Color kGreen = Color(0xFF0B5D1E);

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  // Nothing is awaited here: the window + splash appear instantly, the script is prepared in parallel (a few ms).
  runApp(const LedgerApp());
}

const _jsFiles = [
  'inject.js',
  'logo-b64.js',
  'ledger-core.js',
  'xlsx-reader.js',
  'ledger-xlsx.js',
  'content.js',
];

/// One user-script = inject.js (captures the GIMIS session) + the STORE LEDGER panel.
/// Uses the freshly downloaded JS when available, otherwise the JS bundled in the app.
///
/// SPEED: the heavy panel (UI, timers, logo) is NOT built while the login page is showing, so typing the
/// email/password and pressing Login runs in a clean, light page - like plain Chrome. The panel boots once,
/// the moment GIMIS leaves /login (only the tiny session-capture hook runs on the login page).
Future<String> buildScript(Map<String, String>? over) async {
  final parts = await Future.wait<String>([
    for (final n in _jsFiles)
      over?[n] != null ? Future<String>.value(over![n]!) : rootBundle.loadString('assets/js/$n'),
  ]);
  final inject = parts.first;
  final libs = parts.skip(1).join('\n;\n');
  return '''(function () {
try {
window.__BINCARD_APP__ = true;
$inject
;
var __ledgerBooted = false;
var __ledgerBoot = function () { try {
$libs
} catch (e) { console.error('LEDGER boot', e); } };
var __onLogin = function () { return location.pathname.toLowerCase().indexOf('/login') === 0; };
var __tryBoot = function () {
  if (__ledgerBooted) return true;
  if (__onLogin()) return false;
  __ledgerBooted = true; __ledgerBoot(); return true;
};
var __start = function () {
  if (__tryBoot()) return;
  var t = setInterval(function () { if (__tryBoot()) clearInterval(t); }, 400);
};
if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', __start); } else { __start(); }
} catch (e) { console.error('LEDGER', e); }
})();
''';
}

/// Saves the generated Excel. Phones/tablets: share sheet (Save to Files, Drive, Excel, WhatsApp...).
/// Computers: saved in the Downloads folder and opened.
Future<String> saveXlsx(String name, String b64) async {
  final bytes = base64Decode(b64);
  final safe = name.replaceAll(RegExp(r'[^\w.\-]+'), '_');
  if (Platform.isAndroid || Platform.isIOS) {
    final dir = await getTemporaryDirectory();
    final file = File('${dir.path}/$safe');
    await file.writeAsBytes(bytes, flush: true);
    await Share.shareXFiles(
      [
        XFile(file.path,
            mimeType:
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      ],
      subject: safe,
    );
    return 'shared';
  }
  Directory? dir;
  try {
    dir = await getDownloadsDirectory();
  } catch (_) {}
  dir ??= await getApplicationDocumentsDirectory();
  final file = File('${dir.path}${Platform.pathSeparator}$safe');
  await file.writeAsBytes(bytes, flush: true);
  try {
    if (Platform.isWindows) {
      await Process.run('explorer.exe', [file.path]);
    } else if (Platform.isMacOS) {
      await Process.run('open', [file.path]);
    } else if (Platform.isLinux) {
      await Process.run('xdg-open', [file.path]);
    }
  } catch (_) {}
  return file.path;
}

class LedgerApp extends StatelessWidget {
  const LedgerApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'GPSA STORE LEDGER',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(seedColor: kGreen),
      ),
      home: const HomePage(),
    );
  }
}

class HomePage extends StatefulWidget {
  const HomePage({super.key});

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> with WidgetsBindingObserver {
  InAppWebViewController? _controller;
  // page-load progress is a ValueNotifier: only the thin progress bar repaints (a setState here rebuilt the whole screen + WebView ~100x per page load)
  final ValueNotifier<double> _progress = ValueNotifier<double>(0);
  bool _error = false;
  // splash is a ValueNotifier too, so hiding it never rebuilds the WebView
  final ValueNotifier<bool> _splash = ValueNotifier<bool>(true);
  // browser-style navigation state (only the toolbar buttons repaint)
  final ValueNotifier<bool> _canBack = ValueNotifier<bool>(false);
  final ValueNotifier<bool> _canFwd = ValueNotifier<bool>(false);

  // ---- automatic updates ----
  String? _script; // null for a few ms at start-up, until the JS files are read
  String _jsHash = kJsHash;
  Timer? _timer;
  // "new version ready" bar: hidden by the user until the next start-up
  final ValueNotifier<bool> _updateHidden = ValueNotifier<bool>(false);
  bool _installing = false;
  DateTime _lastCheck = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _prepare();
    // existing Windows installs: show the new publisher name (runs a moment after start-up, never delays login)
    Future<void>.delayed(const Duration(seconds: 5), fixInstalledPublisher);
    // an update that was already downloaded earlier shows its "ready" bar immediately
    initUpdates();
    // the check itself is tiny; the (bigger) download happens quietly in the background
    Future<void>.delayed(const Duration(seconds: 6), _checkUpdates);
    _timer = Timer.periodic(const Duration(minutes: 30), (_) => _checkUpdates());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    _progress.dispose();
    _splash.dispose();
    _canBack.dispose();
    _canFwd.dispose();
    _updateHidden.dispose();
    super.dispose();
  }

  Future<void> _prepare() async {
    final cached = await loadCachedBundle(); // JS downloaded earlier by the auto-updater
    final script = await buildScript(cached?.files);
    if (!mounted) return;
    setState(() {
      _script = script;
      _jsHash = cached?.js ?? kJsHash;
    });
  }

  void _hideSplash() {
    if (_splash.value) _splash.value = false;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _checkUpdates();
  }

  Future<void> _checkUpdates() async {
    if (!updatesEnabled || !mounted) return;
    if (DateTime.now().difference(_lastCheck) < const Duration(minutes: 2)) return;
    _lastCheck = DateTime.now();
    final remote = await fetchRemote();
    if (remote == null || !mounted) return;

    if (remote.native != kNativeHash) {
      // The app itself changed: download it quietly; a bar appears when it is ready (only if it is newer).
      if (remote.build > kBuildNo) unawaited(prepareUpdate(remote));
    } else if (remote.js != _jsHash) {
      // Only the BIN CARD logic changed: silent over-the-air update, no reinstall.
      final b = await downloadJsBundle(remote);
      if (b == null || !mounted) return;
      _script = await buildScript(b.files);
      _jsHash = b.js;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        duration: const Duration(seconds: 12),
        content: const Text('A new version of STORE LEDGER has been downloaded.'),
        action: SnackBarAction(label: 'USE NOW', onPressed: _applyNewScript),
      ));
    }
  }

  Future<void> _applyNewScript() async {
    final c = _controller;
    if (c == null) return;
    await c.removeAllUserScripts();
    await c.addUserScript(
      userScript: UserScript(
        source: _script ?? '',
        injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START,
        forMainFrameOnly: true,
      ),
    );
    await c.reload();
  }

  /// The user tapped UPDATE on the "new version ready" bar.
  Future<void> _installUpdate() async {
    if (_installing) return;
    _installing = true;
    try {
      final err = await installStaged();
      if (err != null && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          duration: const Duration(seconds: 12),
          content: Text(err),
          action: SnackBarAction(label: 'DOWNLOAD', onPressed: openManualDownload),
        ));
      }
    } finally {
      _installing = false;
    }
  }

  /// WhatsApp-style bar: appears only when the new version is completely downloaded.
  Widget _buildUpdateBar() {
    return ValueListenableBuilder<UpdateStatus>(
      valueListenable: updateStatus,
      builder: (_, s, __) => ValueListenableBuilder<bool>(
        valueListenable: _updateHidden,
        builder: (_, hidden, __) {
          if (s.phase != UpdatePhase.ready || hidden) return const SizedBox.shrink();
          return Container(
            color: kGreen,
            padding: const EdgeInsets.fromLTRB(14, 4, 2, 4),
            child: Row(
              children: [
                const Icon(Icons.system_update_rounded, color: Colors.white, size: 20),
                const SizedBox(width: 10),
                const Expanded(
                  child: Text('A new version is ready',
                      style: TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
                ),
                TextButton(
                  style: TextButton.styleFrom(
                    backgroundColor: Colors.white,
                    foregroundColor: kGreen,
                    visualDensity: VisualDensity.compact,
                  ),
                  onPressed: _installUpdate,
                  child: Text(Platform.isWindows ? 'RESTART & UPDATE' : 'UPDATE'),
                ),
                IconButton(
                  tooltip: 'Later',
                  visualDensity: VisualDensity.compact,
                  icon: const Icon(Icons.close_rounded, color: Colors.white70, size: 18),
                  onPressed: () => _updateHidden.value = true,
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  Future<void> _refreshNav() async {
    final c = _controller;
    if (c == null) return;
    try {
      final b = await c.canGoBack();
      final f = await c.canGoForward();
      if (!mounted) return;
      _canBack.value = b;
      _canFwd.value = f;
    } catch (_) {}
  }

  Future<void> _goBack() async {
    final c = _controller;
    if (c != null && await c.canGoBack()) await c.goBack();
  }

  Future<void> _goForward() async {
    final c = _controller;
    if (c != null && await c.canGoForward()) await c.goForward();
  }

  /// Reload the page that is open now (GIMIS keeps the session). If nothing has loaded yet, open the login page.
  Future<void> _reload() async {
    final c = _controller;
    if (c == null) return;
    setState(() => _error = false);
    _progress.value = 0;
    WebUri? u;
    try {
      u = await c.getUrl();
    } catch (_) {}
    if (u == null || u.toString().isEmpty || u.toString() == 'about:blank') {
      _splash.value = true;
      await c.loadUrl(urlRequest: URLRequest(url: WebUri(kLoginUrl)));
    } else {
      await c.reload();
    }
  }

  Widget _navButton(IconData icon, String tip, ValueListenable<bool> enabled, VoidCallback onTap) {
    return ValueListenableBuilder<bool>(
      valueListenable: enabled,
      builder: (_, on, __) => IconButton(
        tooltip: tip,
        icon: Icon(icon),
        iconSize: 22,
        visualDensity: VisualDensity.compact,
        color: kGreen,
        disabledColor: const Color(0x4D0B5D1E),
        onPressed: on ? onTap : null,
      ),
    );
  }

  /// Thin browser-style bar, always visible on every screen: Back, Forward, Reload (Stop while loading).
  Widget _buildToolbar() {
    return Container(
      height: 42,
      decoration: const BoxDecoration(
        color: Color(0xFFF1F6F2),
        border: Border(bottom: BorderSide(color: Color(0x1F0B5D1E))),
      ),
      child: Row(
        children: [
          const SizedBox(width: 4),
          _navButton(Icons.arrow_back_rounded, 'Back', _canBack, _goBack),
          _navButton(Icons.arrow_forward_rounded, 'Forward', _canFwd, _goForward),
          ValueListenableBuilder<double>(
            valueListenable: _progress,
            builder: (_, p, __) {
              final loading = p > 0 && p < 1 && !_error;
              return IconButton(
                tooltip: loading ? 'Stop' : 'Reload',
                icon: Icon(loading ? Icons.close_rounded : Icons.refresh_rounded),
                iconSize: 22,
                visualDensity: VisualDensity.compact,
                color: kGreen,
                onPressed: () {
                  if (loading) {
                    _controller?.stopLoading();
                  } else {
                    _reload();
                  }
                },
              );
            },
          ),
          const Spacer(),
          const Padding(
            padding: EdgeInsets.only(right: 12),
            child: Text(
              'Powered By e-LAPS',
              style: TextStyle(fontSize: 9, letterSpacing: 0.8, color: Color(0x660B5D1E)),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final c = _controller;
        if (c != null && await c.canGoBack()) {
          await c.goBack();
        } else {
          SystemNavigator.pop();
        }
      },
      child: CallbackShortcuts(
      bindings: <ShortcutActivator, VoidCallback>{
        const SingleActivator(LogicalKeyboardKey.arrowLeft, alt: true): _goBack,
        const SingleActivator(LogicalKeyboardKey.arrowRight, alt: true): _goForward,
        const SingleActivator(LogicalKeyboardKey.f5): _reload,
        const SingleActivator(LogicalKeyboardKey.keyR, control: true): _reload,
      },
      child: Focus(
      autofocus: true,
      child: Scaffold(
      backgroundColor: Colors.white,
      body: SafeArea(
        child: Column(
          children: [
            _buildToolbar(),
            _buildUpdateBar(),
            Expanded(
        child: Stack(
          children: [
            if (_script != null)
            InAppWebView(
              initialUrlRequest: URLRequest(url: WebUri(kLoginUrl)),
              initialUserScripts: UnmodifiableListView<UserScript>([
                UserScript(
                  source: _script!,
                  injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START,
                  forMainFrameOnly: true,
                ),
              ]),
              initialSettings: InAppWebViewSettings(
                javaScriptEnabled: true,
                supportZoom: false,
                thirdPartyCookiesEnabled: true,
                isInspectable: kDebugMode,
              ),
              onWebViewCreated: (c) {
                _controller = c;
                c.addJavaScriptHandler(
                  handlerName: 'saveXlsx',
                  callback: (args) async {
                    try {
                      return await saveXlsx(args[0] as String, args[1] as String);
                    } catch (e) {
                      return 'error: $e';
                    }
                  },
                );
              },
              onProgressChanged: (c, p) {
                if (!mounted) return;
                _progress.value = p / 100;
                if (p >= 70) _hideSplash(); // show the page as soon as it is mostly there (like Chrome)
              },
              onPageCommitVisible: (c, u) => _hideSplash(),
              onUpdateVisitedHistory: (c, u, isReload) => _refreshNav(),
              onLoadStop: (c, u) {
                _refreshNav();
                _hideSplash();
                if (mounted && _error) setState(() => _error = false);
              },
              onReceivedError: (c, request, error) {
                if (request.isForMainFrame == true && mounted) {
                  _hideSplash();
                  setState(() => _error = true);
                }
              },
            ),
            ValueListenableBuilder<double>(
              valueListenable: _progress,
              builder: (context, p, _) => (p < 1 && !_error)
                  ? LinearProgressIndicator(
                      value: p,
                      minHeight: 3,
                      color: kGreen,
                      backgroundColor: Colors.transparent,
                    )
                  : const SizedBox.shrink(),
            ),
            ValueListenableBuilder<bool>(
              valueListenable: _splash,
              builder: (context, show, _) => (show && !_error)
                  ? Positioned.fill(
                      child: Container(
                        color: Colors.white,
                        alignment: Alignment.center,
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            ClipRRect(
                              borderRadius: BorderRadius.circular(22),
                              child: Image.asset('assets/icon/icon.png', width: 130, height: 130),
                            ),
                            const SizedBox(height: 22),
                            const CircularProgressIndicator(color: kGreen),
                            const SizedBox(height: 14),
                            const Text('Opening GIMIS...',
                                style: TextStyle(color: kGreen, fontWeight: FontWeight.w600)),
                            const SizedBox(height: 28),
                            const Text('Powered By e-LAPS',
                                style: TextStyle(fontSize: 9, letterSpacing: 0.8, color: Color(0x660B5D1E))),
                          ],
                        ),
                      ),
                    )
                  : const SizedBox.shrink(),
            ),
            if (_error)
              Positioned.fill(
                child: Container(
                  color: Colors.white,
                  alignment: Alignment.center,
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.wifi_off_rounded, size: 64, color: kGreen),
                      const SizedBox(height: 14),
                      const Text('Cannot reach GIMIS',
                          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 6),
                      const Text('Check your internet connection and try again.',
                          textAlign: TextAlign.center),
                      const SizedBox(height: 18),
                      FilledButton.icon(
                        style: FilledButton.styleFrom(backgroundColor: kGreen),
                        onPressed: _reload,
                        icon: const Icon(Icons.refresh),
                        label: const Text('Try again'),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
            ),
          ],
        ),
      ),
      ),
      ),
      ),
    );
  }
}
