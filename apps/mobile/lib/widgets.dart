import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api.dart';

typedef LoadRecord = Future<Record> Function(SkillApi api);

void openPage(BuildContext context, Widget child) {
  Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => child));
}

void toast(BuildContext context, Object message) =>
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message.toString())));

String localized(Object? value) =>
    const <String, String>{
      'online': '线上',
      'onsite': '上门',
      'at_store': '到店',
      'hour': '小时',
      'session': '次',
      'day': '天',
      'pending_payment': '待付款',
      'paid': '待达人接单',
      'accepted': '已接单',
      'in_service': '服务中',
      'pending_confirm': '待确认',
      'completed': '已完成',
      'cancelled': '已取消',
      'refunding': '退款中',
      'refunded': '已退款',
      'disputed': '纠纷中',
      'open': '可报名',
      'chosen': '已选人',
      'closed': '已关闭',
      'expired': '已到期',
      'applied': '已报名',
      'passed': '已通过',
      'failed': '失败',
      'unverified': '未认证',
      'pending': '待处理',
      'reviewing': '待审核',
      'approved': '已通过',
      'rejected': '已驳回',
      'paying': '出款中',
      'succeeded': '成功',
      'offline': '已下架',
      'draft': '草稿',
    }[value] ??
    value?.toString() ??
    '—';

String localTime(Object? value) {
  final date = DateTime.tryParse(value?.toString() ?? '')?.toLocal();
  if (date == null) return '—';
  String pad(int value) => value.toString().padLeft(2, '0');
  return '${date.month}月${date.day}日 ${pad(date.hour)}:${pad(date.minute)}';
}

class LoadedPage extends ConsumerStatefulWidget {
  const LoadedPage({
    super.key,
    required this.load,
    required this.builder,
    this.title,
  });
  final String? title;
  final LoadRecord load;
  final List<Widget> Function(
    BuildContext context,
    Record data,
    VoidCallback reload,
  )
  builder;

  @override
  ConsumerState<LoadedPage> createState() => _LoadedPageState();
}

class _LoadedPageState extends ConsumerState<LoadedPage> {
  late Future<Record> _data;
  @override
  void initState() {
    super.initState();
    _data = widget.load(ref.read(apiProvider));
  }

  @override
  void didUpdateWidget(covariant LoadedPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.key != widget.key) _data = widget.load(ref.read(apiProvider));
  }

  Future<void> reload() async {
    final next = widget.load(ref.read(apiProvider));
    setState(() {
      _data = next;
    });
    try {
      await next;
    } catch (_) {
      /* FutureBuilder displays the error. */
    }
  }

  @override
  Widget build(BuildContext context) {
    final body = FutureBuilder<Record>(
      future: _data,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return ErrorPanel(error: snapshot.error!, retry: reload);
        }
        return RefreshIndicator(
          onRefresh: reload,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 32),
            children: widget.builder(context, snapshot.data ?? {}, reload),
          ),
        );
      },
    );
    return widget.title == null
        ? body
        : Scaffold(
            appBar: AppBar(title: Text(widget.title!)),
            body: body,
          );
  }
}

class ErrorPanel extends StatelessWidget {
  const ErrorPanel({super.key, required this.error, required this.retry});
  final Object error;
  final VoidCallback retry;
  @override
  Widget build(BuildContext context) => Center(
    child: Card(
      margin: const EdgeInsets.all(16),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(error.toString(), textAlign: TextAlign.center),
            TextButton(onPressed: retry, child: const Text('重试')),
          ],
        ),
      ),
    ),
  );
}

class PagedList extends ConsumerStatefulWidget {
  const PagedList({
    super.key,
    required this.path,
    this.query = const {},
    required this.row,
    this.empty = '暂无记录',
  });
  final String path;
  final Record query;
  final Widget Function(Record) row;
  final String empty;
  @override
  ConsumerState<PagedList> createState() => _PagedListState();
}

class _PagedListState extends ConsumerState<PagedList> {
  final _items = <Record>[];
  String? _cursor;
  Object? _error;
  bool _busy = false;
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    _load(reset: true);
  }

  Future<void> _load({bool reset = false}) async {
    if (!reset && _busy) return;
    final generation = ++_generation;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final response = await ref
          .read(apiProvider)
          .get(
            widget.path,
            query: {
              ...widget.query,
              if (!reset && _cursor != null) 'cursor': _cursor,
            },
          );
      if (!mounted || generation != _generation) return;
      setState(() {
        if (reset) _items.clear();
        _items.addAll(records(response['items']));
        _cursor = response['next_cursor']?.toString();
      });
    } catch (error) {
      if (mounted && generation == _generation) setState(() => _error = error);
    } finally {
      if (mounted && generation == _generation) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items.isEmpty && _busy) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_items.isEmpty && _error != null) {
      return ErrorPanel(error: _error!, retry: () => _load(reset: true));
    }
    return RefreshIndicator(
      onRefresh: () => _load(reset: true),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          if (_items.isEmpty)
            Padding(
              padding: EdgeInsets.only(
                top: MediaQuery.sizeOf(context).height * .15,
              ),
              child: Center(child: NoticeCard(widget.empty)),
            ),
          ..._items.map(widget.row),
          if (_error != null) NoticeCard(_error.toString()),
          if (_cursor != null)
            OutlinedButton(
              onPressed: _busy ? null : _load,
              child: Text(_busy ? '载入中' : '加载更多'),
            ),
        ],
      ),
    );
  }
}

class NoticeCard extends StatelessWidget {
  const NoticeCard(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 18),
      child: Text(
        text,
        textAlign: TextAlign.center,
        style: const TextStyle(fontWeight: FontWeight.w600),
      ),
    ),
  );
}

class SectionHeading extends StatelessWidget {
  const SectionHeading(this.label, {super.key});
  final String label;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 16, bottom: 8),
    child: Text(
      label,
      style: Theme.of(context).textTheme.titleMedium
          ?.copyWith(fontWeight: FontWeight.w700),
    ),
  );
}

class SubmitButton extends StatefulWidget {
  const SubmitButton(
    this.label,
    this.submit, {
    super.key,
    this.outlined = false,
  });
  final String label;
  final Future<void> Function() submit;
  final bool outlined;
  @override
  State<SubmitButton> createState() => _SubmitButtonState();
}

class _SubmitButtonState extends State<SubmitButton> {
  bool _busy = false;
  Future<void> _submit() async {
    setState(() => _busy = true);
    try {
      await widget.submit();
    } catch (error) {
      if (mounted) toast(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final child = _busy
        ? const SizedBox(
            width: 17,
            height: 17,
            child: CircularProgressIndicator(strokeWidth: 2),
          )
        : Text(widget.label);
    return widget.outlined
        ? OutlinedButton(onPressed: _busy ? null : _submit, child: child)
        : FilledButton(onPressed: _busy ? null : _submit, child: child);
  }
}

Future<String?> askText(
  BuildContext context,
  String label, {
  int limit = 500,
}) async {
  String value = '';
  return showDialog<String>(
    context: context,
    builder: (dialog) => AlertDialog(
      title: Text(label),
      content: TextField(
        autofocus: true,
        maxLength: limit,
        onChanged: (text) => value = text,
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(dialog),
          child: const Text('取消'),
        ),
        TextButton(
          onPressed: () => Navigator.pop(dialog, value.trim()),
          child: const Text('确定'),
        ),
      ],
    ),
  );
}

Future<DateTime?> chooseDateTime(BuildContext context, DateTime initial) async {
  final today = DateUtils.dateOnly(DateTime.now());
  final date = await showDatePicker(
    context: context,
    initialDate: initial,
    firstDate: today,
    lastDate: today.add(const Duration(days: 180)),
  );
  if (date == null || !context.mounted) return null;
  final time = await showTimePicker(
    context: context,
    initialTime: TimeOfDay.fromDateTime(initial),
  );
  if (time == null) return null;
  return DateTime(date.year, date.month, date.day, time.hour, time.minute);
}
