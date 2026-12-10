import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';

const appBuildNumber = int.fromEnvironment('APP_BUILD_NUMBER', defaultValue: 1);

class AppVersionInfo {
  const AppVersionInfo({
    required this.updateAvailable,
    required this.forceUpdate,
    required this.currentBuild,
    this.latestVersion,
    this.downloadUrl,
    this.releaseNotes,
  });

  factory AppVersionInfo.fromJson(Record data) {
    final latest = object(data['latest']);
    return AppVersionInfo(
      updateAvailable: data['update_available'] == true,
      forceUpdate: data['force_update'] == true,
      currentBuild: int.tryParse('${data['current_build']}') ?? appBuildNumber,
      latestVersion: str(latest, 'version').isEmpty
          ? null
          : str(latest, 'version'),
      downloadUrl: str(latest, 'download_url').isEmpty
          ? null
          : str(latest, 'download_url'),
      releaseNotes: str(latest, 'release_notes').isEmpty
          ? null
          : str(latest, 'release_notes'),
    );
  }

  final bool updateAvailable;
  final bool forceUpdate;
  final int currentBuild;
  final String? latestVersion;
  final String? downloadUrl;
  final String? releaseNotes;
}

String currentAppPlatform() {
  if (defaultTargetPlatform == TargetPlatform.android) return 'android';
  return 'ios';
}

Future<AppVersionInfo?> fetchAppVersion(
  SkillApi api, {
  String? platform,
  int build = appBuildNumber,
}) async {
  try {
    final data = await api.call(
      'GET',
      '/app/version',
      authenticated: false,
      query: {'platform': platform ?? currentAppPlatform(), 'build': build},
    );
    return AppVersionInfo.fromJson(object(data));
  } catch (_) {
    return null;
  }
}

final appVersionCheckProvider = FutureProvider<AppVersionInfo?>((ref) async {
  return fetchAppVersion(ref.read(apiProvider));
}, retry: (_, _) => null);

Future<void> showVersionUpdateDialog(
  BuildContext context,
  AppVersionInfo info,
) async {
  if (!info.updateAvailable) return;
  await showDialog<void>(
    context: context,
    barrierDismissible: !info.forceUpdate,
    builder: (dialogContext) => PopScope(
      canPop: !info.forceUpdate,
      child: AlertDialog(
        title: Text(info.forceUpdate ? '需要更新版本' : '发现新版本'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (info.latestVersion != null)
              Text('最新版本：v${info.latestVersion}'),
            const SizedBox(height: 8),
            Text(
              info.releaseNotes ??
                  (info.forceUpdate
                      ? '当前版本已停止支持，请先更新后再继续使用。'
                      : '新版本包含安全与体验优化，建议立即更新。'),
            ),
          ],
        ),
        actions: [
          if (!info.forceUpdate)
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('稍后再说'),
            ),
          FilledButton(
            onPressed: () async {
              final uri = info.downloadUrl == null
                  ? null
                  : Uri.tryParse(info.downloadUrl!);
              if (uri != null && uri.scheme == 'https' && uri.host.isNotEmpty) {
                await launchUrl(uri, mode: LaunchMode.externalApplication);
              }
              if (!info.forceUpdate && dialogContext.mounted) {
                Navigator.pop(dialogContext);
              }
            },
            child: const Text('前往更新'),
          ),
        ],
      ),
    ),
  );
}
