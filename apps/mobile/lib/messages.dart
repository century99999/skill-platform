import 'dart:async';

import 'package:image_picker/image_picker.dart';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tencent_cloud_chat_sdk/enum/V2TimAdvancedMsgListener.dart';
import 'package:tencent_cloud_chat_sdk/enum/log_level_enum.dart';
import 'package:tencent_cloud_chat_sdk/manager/v2_tim_manager.dart';
import 'package:tencent_cloud_chat_sdk/models/v2_tim_conversation.dart';
import 'package:tencent_cloud_chat_sdk/models/v2_tim_message.dart';

import 'api.dart';
import 'compliance.dart';
import 'widgets.dart';

String sendError(int code) => switch (code) {
  20007 => '因拉黑关系无法发送消息',
  20006 => '消息被拦截，请检查是否存在拉黑关系、对方隐私设置或内容限制',
  _ => '消息发送失败，请稍后再试',
};
Widget _bubble(V2TimMessage message) {
  if (message.imageElem == null) return Text(message.textElem?.text ?? '');
  final urls =
      message.imageElem?.imageList
          ?.where((i) => i?.type == 1)
          .map((i) => i?.url ?? '') ??
      [];
  final uri = urls.isEmpty ? null : Uri.tryParse(urls.first);
  if (uri == null || uri.scheme != 'https' || uri.host.isEmpty) {
    return const Text('图片暂不可用');
  }
  return Image.network(
    uri.toString(),
    width: 176,
    height: 176,
    fit: BoxFit.contain,
    cacheWidth: 528,
    errorBuilder: (_, _, _) => const Text('图片加载失败'),
  );
}

class _ChatConnection {
  final sdk = V2TIMManager();
  Future<void> _pending = Future.value();
  Object? _owner;
  int? _app;

  Future<T> _schedule<T>(Future<T> Function() operation) {
    final result = _pending.then((_) => operation());
    _pending = result.then((_) {}, onError: (Object _, StackTrace _) {});
    return result;
  }

  Future<void> connect(Object owner, int app, String user, String signature) =>
      _schedule(() async {
        if (_owner != null) {
          final logout = await sdk.logout();
          if (logout.code != 0) throw const ApiException('无法切换消息账号');
          _owner = null;
        }
        if (_app != app) {
          if (_app != null) {
            await sdk.unInitSDK();
            _app = null;
          }
          final result = await sdk.initSDK(
            sdkAppID: app,
            loglevel: LogLevelEnum.V2TIM_LOG_NONE,
            showImLog: false,
          );
          if (result.code != 0 || result.data != true) {
            throw const ApiException('消息服务暂不可用');
          }
          _app = app;
        }
        final result = await sdk.login(userID: user, userSig: signature);
        if (result.code != 0) throw const ApiException('暂时无法登录消息服务');
        _owner = owner;
      });

  Future<void> disconnect(Object owner) => _schedule(() async {
    if (_owner != owner) return;
    final result = await sdk.logout();
    if (result.code == 0) _owner = null;
  });
}

final _connection = _ChatConnection();
final _chat = FutureProvider.autoDispose<V2TIMManager?>((ref) async {
  if (ref.watch(privacyConsentProvider).value != true) return null;
  if (kIsWeb ||
      (defaultTargetPlatform != TargetPlatform.android &&
          defaultTargetPlatform != TargetPlatform.iOS)) {
    return null;
  }
  final api = ref.watch(apiProvider);
  final user = ref.watch(sessionProvider.select((value) => value?.id));
  if (user == null) return null;
  final owner = Object();
  var cancelled = false;
  ref.onDispose(() {
    cancelled = true;
    unawaited(_connection.disconnect(owner).catchError((Object _) {}));
  });
  final info = await api.get('/im/usersig');
  final app = info['sdk_app_id'];
  if (app == null || cancelled) return null;
  final signature = str(info, 'user_sig');
  if (app is! int || signature.isEmpty || str(info, 'user_id') != user) {
    throw const ApiException('消息凭证无效');
  }
  await _connection.connect(owner, app, user, signature);
  return cancelled ? null : _connection.sdk;
}, retry: (_, _) => null);

class MessagesPage extends StatefulWidget {
  const MessagesPage({super.key, this.peer});
  final String? peer;

  @override
  State<MessagesPage> createState() => _MessagesPageState();
}

class _MessagesPageState extends State<MessagesPage> {
  bool _enabled = false;
  @override
  Widget build(BuildContext context) {
    if (!_enabled) {
      return Center(
        child: FilledButton(
          onPressed: () => setState(() => _enabled = true),
          child: const Text('启用站内消息'),
        ),
      );
    }
    return _ConnectedMessages(peer: widget.peer);
  }
}

class _ConnectedMessages extends ConsumerWidget {
  const _ConnectedMessages({this.peer});
  final String? peer;

  @override
  Widget build(BuildContext context, WidgetRef ref) => ref
      .watch(_chat)
      .when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (error, _) =>
            ErrorPanel(error: error, retry: () => ref.invalidate(_chat)),
        data: (sdk) {
          if (sdk == null) {
            return const Center(child: NoticeCard('当前环境未启用腾讯云消息'));
          }
          final target = peer;
          if (target != null) return _Conversation(sdk, target);
          return _ConversationList(sdk);
        },
      );
}

class _ConversationList extends StatefulWidget {
  const _ConversationList(this.sdk);
  final V2TIMManager sdk;

  @override
  State<_ConversationList> createState() => _ConversationListState();
}

class _ConversationListState extends State<_ConversationList> {
  late Future<List<V2TimConversation>> _conversations = _load();
  late final V2TimAdvancedMsgListener _listener = V2TimAdvancedMsgListener(
    onRecvNewMessage: (_) {
      if (mounted) setState(() => _conversations = _load());
    },
  );

  @override
  void initState() {
    super.initState();
    unawaited(
      widget.sdk.v2TIMMessageManager.addAdvancedMsgListener(
        listener: _listener,
      ),
    );
  }

  @override
  void dispose() {
    unawaited(
      widget.sdk.v2TIMMessageManager.removeAdvancedMsgListener(
        listener: _listener,
      ),
    );
    super.dispose();
  }

  Future<List<V2TimConversation>> _load() async {
    final chats = <V2TimConversation>[];
    String next = '0';
    final seen = <String>{};
    while (seen.add(next)) {
      final result = await widget.sdk.v2TIMConversationManager
          .getConversationList(nextSeq: next, count: 50);
      if (result.code != 0) throw const ApiException('暂时无法读取会话');
      final data = result.data;
      chats.addAll(
        (data?.conversationList ?? []).whereType<V2TimConversation>().where(
          (item) => item.userID?.isNotEmpty == true,
        ),
      );
      if (data?.isFinished != false ||
          data?.nextSeq?.isNotEmpty != true ||
          !mounted) {
        break;
      }
      next = data!.nextSeq!;
    }
    return chats;
  }

  @override
  Widget build(BuildContext context) => FutureBuilder(
    future: _conversations,
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      if (snapshot.hasError) {
        return ErrorPanel(
          error: snapshot.error!,
          retry: () => setState(() => _conversations = _load()),
        );
      }
      final rows = snapshot.data ?? [];
      if (rows.isEmpty) {
        return const Center(child: NoticeCard('暂无会话，可从技能详情联系达人'));
      }
      return ListView(
        padding: const EdgeInsets.all(16),
        children: [
          for (final row in rows)
            Card(
              child: ListTile(
                title: Text(row.showName ?? row.userID!),
                subtitle: Text(
                  row.lastMessage?.imageElem != null
                      ? '[图片]'
                      : row.lastMessage?.textElem?.text ?? '',
                ),
                trailing: row.unreadCount != null && row.unreadCount! > 0
                    ? Text('${row.unreadCount} 条未读')
                    : null,
                onTap: () async {
                  await Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => Scaffold(
                        appBar: AppBar(title: Text(row.showName ?? '站内消息')),
                        body: SafeArea(
                          child: _Conversation(widget.sdk, row.userID!),
                        ),
                      ),
                    ),
                  );
                  if (mounted) setState(() => _conversations = _load());
                },
              ),
            ),
        ],
      );
    },
  );
}

class _Conversation extends StatefulWidget {
  const _Conversation(this.sdk, this.peer);
  final V2TIMManager sdk;
  final String peer;

  @override
  State<_Conversation> createState() => _ConversationState();
}

class _ConversationState extends State<_Conversation> {
  final _input = TextEditingController();
  late Future<List<V2TimMessage>> _history = _load();
  late final V2TimAdvancedMsgListener _listener = V2TimAdvancedMsgListener(
    onRecvNewMessage: (message) {
      if (mounted && message.userID == widget.peer) {
        setState(() => _history = _load());
      }
    },
  );

  @override
  void initState() {
    super.initState();
    unawaited(
      widget.sdk.v2TIMMessageManager.addAdvancedMsgListener(
        listener: _listener,
      ),
    );
  }

  @override
  void dispose() {
    unawaited(
      widget.sdk.v2TIMMessageManager.removeAdvancedMsgListener(
        listener: _listener,
      ),
    );
    _input.dispose();
    super.dispose();
  }

  Future<List<V2TimMessage>> _load() async {
    final manager = widget.sdk.v2TIMMessageManager;
    final result = await manager.getC2CHistoryMessageList(
      userID: widget.peer,
      count: 50,
    );
    if (result.code != 0) throw const ApiException('暂时无法读取消息');
    if (mounted) {
      await widget.sdk.v2TIMConversationManager
          .cleanConversationUnreadMessageCount(
            conversationID: 'c2c_${widget.peer}',
            cleanTimestamp: 0,
            cleanSequence: 0,
          );
    }
    return (result.data ?? [])
        .where(
          (message) =>
              message.textElem?.text != null || message.imageElem != null,
        )
        .toList();
  }

  Future<void> _image() async {
    final image = await ImagePicker().pickImage(
      source: ImageSource.gallery,
      maxWidth: 2048,
      maxHeight: 2048,
      imageQuality: 85,
      requestFullMetadata: false,
    );
    if (image != null && mounted) await _send(image.path);
  }

  Future<void> _send([String? path]) async {
    final text = _input.text.trim();
    if (text.isEmpty && path == null) return;
    final manager = widget.sdk.v2TIMMessageManager;
    final created = path == null
        ? await manager.createTextMessage(text: text)
        : await manager.createImageMessage(imagePath: path);
    final message = created.data?.messageInfo;
    if (created.code != 0 || message == null || !mounted) {
      throw const ApiException('暂时无法准备消息');
    }
    final response = await manager.sendMessage(
      message: message,
      receiver: widget.peer,
      groupID: '',
    );
    if (response.code != 0) throw ApiException(sendError(response.code));
    if (!mounted) return;
    if (path == null && _input.text.trim() == text) _input.clear();
    setState(() => _history = _load());
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Expanded(
        child: FutureBuilder(
          future: _history,
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return ErrorPanel(
                error: snapshot.error!,
                retry: () => setState(() => _history = _load()),
              );
            }
            if (!snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }
            final messages = snapshot.data!;
            return ListView.builder(
              reverse: true,
              itemCount: messages.length,
              itemBuilder: (context, index) {
                final message = messages[index];
                return Align(
                  alignment: message.isSelf == true
                      ? Alignment.centerRight
                      : Alignment.centerLeft,
                  child: Card(
                    child: Padding(
                      padding: const EdgeInsets.all(10),
                      child: _bubble(message),
                    ),
                  ),
                );
              },
            );
          },
        ),
      ),
      Padding(
        padding: const EdgeInsets.all(12),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: TextField(
                controller: _input,
                maxLength: 2000,
                maxLines: 3,
                minLines: 1,
                decoration: const InputDecoration(labelText: '消息'),
              ),
            ),
            const SizedBox(width: 8),
            SubmitButton('图片', _image, outlined: true),
            const SizedBox(width: 4),
            SubmitButton('发送', _send),
          ],
        ),
      ),
    ],
  );
}
