import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:url_launcher/url_launcher.dart';

/// Injected by the GitHub build (--dart-define). Empty/"dev" on a local run => updates are off.
const String kNativeHash = String.fromEnvironment('NATIVE_HASH', defaultValue: 'dev');
const String kJsHash = String.fromEnvironment('JS_HASH', defaultValue: 'dev');
const String kRepo = String.fromEnvironment('GITHUB_REPO');

/// Build number of THIS app (GitHub run number). An update is only ever offered when the
/// published build is HIGHER than this one, so an update can never repeat or go backwards.
const int kBuildNo = int.fromEnvironment('BUILD_NO', defaultValue: 0);

/// The publisher name shown everywhere a publisher is displayed.
const String kPublisher = 'John Chambala James';

/// Windows only: computers that installed an older Setup.exe still list the old publisher ("GPSA") in
/// Settings > Apps. Rewrites that one value once per start-up (only if the app's uninstall entry exists).
Future<void> fixInstalledPublisher() async {
  if (!Platform.isWindows) return;
  try {
    const key = r'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{3E9A1C77-5B64-4F0D-8C2A-91D7E4B60A53}_is1';
    final q = await Process.run('reg', ['query', key, '/v', 'Publisher']);
    if (q.exitCode != 0 || '${q.stdout}'.contains(kPublisher)) return;
    await Process.run('reg', ['add', key, '/v', 'Publisher', '/t', 'REG_SZ', '/d', kPublisher, '/f']);
  } catch (_) {}
}

bool get updatesEnabled => kRepo.isNotEmpty && kNativeHash != 'dev';
String get _feed => 'https://github.com/$kRepo/releases/download/latest';

// ---------------------------------------------------------------------------------------------
// What the latest GitHub build says (version.json)
// ---------------------------------------------------------------------------------------------

class RemoteInfo {
  RemoteInfo(this.native, this.js, this.build, this.notes, this.apk, this.windows, this.macos,
      this.apkSize, this.windowsSize);
  final String native, js, notes;
  final int build;
  final String? apk, windows, macos;
  final int? apkSize, windowsSize;

  factory RemoteInfo.fromJson(Map<String, dynamic> j) => RemoteInfo(
        '${j['native']}',
        '${j['js']}',
        int.tryParse('${j['build']}') ?? 0,
        '${j['notes'] ?? ''}',
        j['apk'] as String?,
        j['windows'] as String?,
        j['macos'] as String?,
        int.tryParse('${j['apkSize']}'),
        int.tryParse('${j['windowsSize']}'),
      );

  String? get nativeUrl => Platform.isAndroid
      ? apk
      : Platform.isWindows
          ? windows
          : macos;

  int? get nativeSize => Platform.isAndroid
      ? apkSize
      : Platform.isWindows
          ? windowsSize
          : null;

  /// The app itself changed AND the published build is newer than the one running.
  bool get needsApp => native != kNativeHash && build > kBuildNo;
}

Future<RemoteInfo?> fetchRemote() async {
  if (!updatesEnabled) return null;
  try {
    final r = await http
        .get(Uri.parse('$_feed/version.json'), headers: {'Cache-Control': 'no-cache'})
        .timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return null;
    return RemoteInfo.fromJson(jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>);
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// JavaScript over-the-air (silent, no reinstall)
// ---------------------------------------------------------------------------------------------

/// JavaScript downloaded earlier (over-the-air), valid only for the same native build.
class CachedBundle {
  CachedBundle(this.js, this.files);
  final String js;
  final Map<String, String> files;
}

Future<File> _cacheFile() async {
  final d = await getApplicationSupportDirectory();
  return File('${d.path}${Platform.pathSeparator}js-bundle.json');
}

Future<CachedBundle?> loadCachedBundle() async {
  if (!updatesEnabled) return null;
  try {
    final f = await _cacheFile();
    if (!await f.exists()) return null;
    final j = jsonDecode(await f.readAsString()) as Map<String, dynamic>;
    if ('${j['native']}' != kNativeHash) return null; // app was updated: bundled JS is newer
    final files = (j['files'] as Map).map((k, v) => MapEntry('$k', '$v'));
    return CachedBundle('${j['js']}', files);
  } catch (_) {
    return null;
  }
}

/// Downloads the new JavaScript. Returns the new bundle, or null when it can't be used.
Future<CachedBundle?> downloadJsBundle(RemoteInfo remote) async {
  try {
    final r = await http
        .get(Uri.parse('$_feed/js-bundle.json'), headers: {'Cache-Control': 'no-cache'})
        .timeout(const Duration(seconds: 60));
    if (r.statusCode != 200) return null;
    final text = utf8.decode(r.bodyBytes);
    final j = jsonDecode(text) as Map<String, dynamic>;
    if ('${j['native']}' != kNativeHash || '${j['js']}' != remote.js) return null;
    final files = (j['files'] as Map).map((k, v) => MapEntry('$k', '$v'));
    if (files.isEmpty) return null;
    final f = await _cacheFile();
    await f.writeAsString(text, flush: true);
    return CachedBundle(remote.js, files);
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// App update, WhatsApp style:
//   1. the new version downloads quietly in the background (resumes if the network drops),
//   2. when it is completely downloaded and checked, a bar says "A new version is ready",
//   3. one tap installs it. Nothing is ever installed or repeated by itself.
// ---------------------------------------------------------------------------------------------

enum UpdatePhase { idle, downloading, ready }

class UpdateStatus {
  const UpdateStatus(this.phase, {this.notes = ''});
  final UpdatePhase phase;
  final String notes;
}

/// The app listens to this to show / hide the "new version ready" bar.
final ValueNotifier<UpdateStatus> updateStatus =
    ValueNotifier<UpdateStatus>(const UpdateStatus(UpdatePhase.idle));

class _Staged {
  _Staged(this.build, this.native, this.path, this.size, this.notes);
  final int build, size;
  final String native, path, notes;

  Map<String, dynamic> toJson() =>
      {'build': build, 'native': native, 'path': path, 'size': size, 'notes': notes};

  bool get usable {
    try {
      final f = File(path);
      return build > kBuildNo && native != kNativeHash && f.existsSync() && f.lengthSync() == size;
    } catch (_) {
      return false;
    }
  }
}

Future<Directory> _updDir() async {
  final d = await getApplicationSupportDirectory();
  final u = Directory('${d.path}${Platform.pathSeparator}update');
  if (!await u.exists()) await u.create(recursive: true);
  return u;
}

Future<File> _stagedMeta() async => File('${(await _updDir()).path}${Platform.pathSeparator}staged.json');

Future<_Staged?> _readStaged() async {
  try {
    final f = await _stagedMeta();
    if (!await f.exists()) return null;
    final j = jsonDecode(await f.readAsString()) as Map<String, dynamic>;
    return _Staged(
      int.tryParse('${j['build']}') ?? 0,
      '${j['native']}',
      '${j['path']}',
      int.tryParse('${j['size']}') ?? -1,
      '${j['notes'] ?? ''}',
    );
  } catch (_) {
    return null;
  }
}

Future<void> _clearStaged([_Staged? st]) async {
  try {
    final f = await _stagedMeta();
    if (await f.exists()) await f.delete();
    if (st != null) {
      final u = File(st.path);
      if (await u.exists()) await u.delete();
    }
  } catch (_) {}
}

/// Call once at start-up. Throws away update files that are already installed (or older than the
/// running app) and, if a complete update is waiting, shows the "ready" bar straight away.
Future<void> initUpdates() async {
  if (!updatesEnabled) return;
  try {
    final dir = await _updDir();
    final st = await _readStaged();
    final keep = <String>{};
    if (st != null && st.usable) {
      keep.add(st.path);
      updateStatus.value = UpdateStatus(UpdatePhase.ready, notes: st.notes);
    } else if (st != null) {
      await _clearStaged(st);
    }
    final entries = await dir.list().toList();
    for (final e in entries) {
      if (e is! File) continue;
      final name = e.uri.pathSegments.last;
      if (name == 'staged.json' || keep.contains(e.path)) continue;
      if (name.startsWith('part-')) {
        final b = int.tryParse(name.substring(5)) ?? 0;
        if (b > kBuildNo) continue; // a half-finished download of a newer build: it will resume
      }
      try {
        await e.delete();
      } catch (_) {}
    }
  } catch (_) {}
}

bool _preparing = false;
String? _pendingUrl; // macOS / Linux: the button just opens the download page

/// Starts the quiet background download of the new app. Safe to call again and again.
Future<void> prepareUpdate(RemoteInfo r) async {
  if (_preparing || !r.needsApp) return;
  final url = r.nativeUrl;
  if (url == null) return;
  _preparing = true;
  try {
    if (Platform.isMacOS || Platform.isLinux) {
      _pendingUrl = url;
      updateStatus.value = UpdateStatus(UpdatePhase.ready, notes: r.notes);
      return;
    }
    final st = await _readStaged();
    if (st != null) {
      if (st.usable && st.build >= r.build) {
        updateStatus.value = UpdateStatus(UpdatePhase.ready, notes: st.notes);
        return;
      }
      await _clearStaged(st); // older or damaged: replace it
    }
    final dir = await _updDir();
    final sep = Platform.pathSeparator;
    final part = File('${dir.path}${sep}part-${r.build}');
    final done = File('${dir.path}${sep}update-${r.build}.${Platform.isAndroid ? 'apk' : 'zip'}');
    updateStatus.value = UpdateStatus(UpdatePhase.downloading, notes: r.notes);
    final ok = await _downloadResumable(url, part, r.nativeSize);
    if (!ok) {
      updateStatus.value = const UpdateStatus(UpdatePhase.idle); // tried again at the next check
      return;
    }
    if (await done.exists()) await done.delete();
    await part.rename(done.path);
    final staged = _Staged(r.build, r.native, done.path, await done.length(), r.notes);
    await (await _stagedMeta()).writeAsString(jsonEncode(staged.toJson()), flush: true);
    updateStatus.value = UpdateStatus(UpdatePhase.ready, notes: r.notes);
  } catch (_) {
    updateStatus.value = const UpdateStatus(UpdatePhase.idle);
  } finally {
    _preparing = false;
  }
}

/// Downloads [url] into [part]; continues from where it stopped if [part] already has data.
/// Returns true only when the file is complete (and has the exact size the release announced).
Future<bool> _downloadResumable(String url, File part, int? expected) async {
  final client = http.Client();
  try {
    var have = await part.exists() ? await part.length() : 0;
    if (expected != null && have > expected) {
      await part.delete();
      have = 0;
    }
    if (expected != null && have == expected) return true;

    final req = http.Request('GET', Uri.parse(url));
    if (have > 0) req.headers['Range'] = 'bytes=$have-';
    final res = await client.send(req).timeout(const Duration(seconds: 30));
    if (res.statusCode == 200) {
      have = 0; // the server ignored the range: start again from zero
    } else if (res.statusCode != 206) {
      if (res.statusCode == 416) await part.delete();
      throw Exception('HTTP ${res.statusCode}');
    }
    final sink = part.openWrite(mode: have > 0 ? FileMode.append : FileMode.write);
    try {
      await for (final chunk in res.stream.timeout(const Duration(seconds: 30))) {
        sink.add(chunk);
      }
      await sink.flush();
    } finally {
      await sink.close();
    }
    final size = await part.length();
    if (expected != null) {
      if (size > expected) await part.delete(); // wrong file: start clean next time
      return size == expected;
    }
    final total = res.contentLength;
    return total == null || size == have + total;
  } catch (_) {
    return false; // the part already downloaded is kept, so the next try continues from there
  } finally {
    client.close();
  }
}

/// The full installer of the latest release, opened in the browser for a manual install.
Future<void> openManualDownload() => launchUrl(
    Uri.parse('$_feed/${Platform.isAndroid ? 'GPSA-STORE-LEDGER.apk' : 'GPSA-STORE-LEDGER-Setup.exe'}'),
    mode: LaunchMode.externalApplication);

/// Called when the user taps UPDATE. Returns an error message, or null when it went well.
/// Android: opens the system installer for the already-downloaded APK (one tap on "Install").
/// Windows: replaces the app files and restarts the app (a few seconds).
Future<String?> installStaged() async {
  if (Platform.isMacOS || Platform.isLinux) {
    final u = _pendingUrl;
    if (u != null) await launchUrl(Uri.parse(u), mode: LaunchMode.externalApplication);
    return null;
  }
  final st = await _readStaged();
  if (st == null || !st.usable) {
    updateStatus.value = const UpdateStatus(UpdatePhase.idle);
    return 'The update file is not ready. It will download again shortly.';
  }

  if (Platform.isAndroid) {
    final r = await OpenFilex.open(st.path, type: 'application/vnd.android.package-archive');
    if (r.type != ResultType.done) return 'Could not open the installer: ${r.message}';
    return null;
  }

  // Windows
  final tmp = await getTemporaryDirectory();
  final sep = Platform.pathSeparator;
  final exe = Platform.resolvedExecutable;
  final dir = File(exe).parent.path;
  final x = '${tmp.path}${sep}gpsa_update_x';
  final bat = File('${tmp.path}${sep}gpsa_update.bat');
  await bat.writeAsString([
    '@echo off',
    'ping -n 2 127.0.0.1 >nul',
    'rmdir /s /q "$x" 2>nul',
    'mkdir "$x"',
    'tar -xf "${st.path}" -C "$x"', // fast; Windows 10 and newer
    'if errorlevel 1 powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath \'${st.path}\' -DestinationPath \'$x\' -Force"',
    'robocopy "$x" "$dir" /E /R:30 /W:2 /NFL /NDL /NJH /NJS /NP', // waits for files still locked while the app closes
    'rmdir /s /q "$x" 2>nul',
    'start "" "$exe"',
  ].join('\r\n'));
  await Process.start('cmd.exe', ['/c', bat.path], mode: ProcessStartMode.detached);
  await Future<void>.delayed(const Duration(milliseconds: 300));
  exit(0);
}
