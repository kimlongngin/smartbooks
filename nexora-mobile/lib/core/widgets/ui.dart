import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import '../l10n/app_strings.dart';
import '../network/api_client.dart';
import '../theme/app_theme.dart';

// ───────────────────────── JSON helpers ─────────────────────────

double toDouble(dynamic v) {
  if (v is num) return v.toDouble();
  if (v is String) return double.tryParse(v) ?? 0;
  return 0;
}

/// Safe reads from API maps: a missing or oddly typed field never crashes a screen.
extension JsonRead on Map<String, dynamic> {
  String str(String k, [String fallback = '']) {
    final v = this[k];
    return v == null ? fallback : v.toString();
  }

  String? strOrNull(String k) {
    final v = this[k];
    if (v == null) return null;
    final s = v.toString();
    return s.isEmpty ? null : s;
  }

  double dbl(String k) => toDouble(this[k]);
  int integer(String k) => toDouble(this[k]).round();
  bool flag(String k) => this[k] == true;
  DateTime? date(String k) => DateTime.tryParse(str(k))?.toLocal();

  Map<String, dynamic> obj(String k) {
    final v = this[k];
    return v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
  }

  Map<String, dynamic>? objOrNull(String k) {
    final v = this[k];
    return v is Map ? Map<String, dynamic>.from(v) : null;
  }

  List<Map<String, dynamic>> list(String k) {
    final v = this[k];
    if (v is! List) return const [];
    return v.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
  }
}

// ───────────────────────── Formatting ─────────────────────────

String fmtMoney(num value, [String currency = 'USD']) {
  if (currency == 'KHR') {
    return '៛${NumberFormat.decimalPattern().format(value.round())}';
  }
  return NumberFormat.currency(symbol: '\$', decimalDigits: 2).format(value);
}

String fmtCompactMoney(num value) {
  if (value.abs() >= 10000) return '\$${NumberFormat.compact().format(value)}';
  return fmtMoney(value);
}

String fmtDate(DateTime? d) => d == null ? '—' : DateFormat('d MMM yyyy').format(d);
String fmtDateShort(DateTime? d) => d == null ? '—' : DateFormat('d MMM').format(d);
String fmtTime(DateTime? d) => d == null ? '—' : DateFormat('HH:mm').format(d);
String fmtDateTime(DateTime? d) => d == null ? '—' : DateFormat('d MMM, HH:mm').format(d);
String isoDay(DateTime d) => DateFormat('yyyy-MM-dd').format(d);

/// "now", "5m", "3h", "2d", or the date for older items.
String fmtAgo(DateTime? d) {
  if (d == null) return '';
  final diff = DateTime.now().difference(d);
  if (diff.inMinutes < 1) return 'now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m';
  if (diff.inHours < 24) return '${diff.inHours}h';
  if (diff.inDays < 7) return '${diff.inDays}d';
  return fmtDateShort(d);
}

/// "CONFIRMED" → "Confirmed", "NOT_RECEIVED" → "Not received".
String humanize(String code) {
  if (code.isEmpty) return code;
  final s = code.replaceAll('_', ' ').toLowerCase();
  return s[0].toUpperCase() + s.substring(1);
}

Color statusColor(String status) {
  switch (status.toUpperCase()) {
    case 'PAID':
    case 'COMPLETED':
    case 'FULFILLED':
    case 'RECEIVED':
    case 'APPROVED':
    case 'HR_VERIFIED':
    case 'WON':
    case 'PRESENT':
    case 'PASS':
    case 'SENT':
      return NexoraColors.success;
    case 'PARTIAL':
    case 'PENDING':
    case 'WAITING':
    case 'SUPERVISOR_APPROVED':
    case 'LATE':
    case 'WARN':
    case 'MISSING_CHECKOUT':
    case 'MISSING_CHECKIN':
    case 'DRAFT':
      return NexoraColors.warning;
    case 'CANCELLED':
    case 'REJECTED':
    case 'LOST':
    case 'UNPAID':
    case 'FAIL':
    case 'ABSENT':
    case 'NOT_RECEIVED':
    case 'REFUNDED':
      return NexoraColors.danger;
    case 'NEW':
    case 'CONFIRMED':
    case 'REPLIED':
      return NexoraColors.primaryBlue;
    default:
      return NexoraColors.mutedText;
  }
}

// ───────────────────────── Feedback ─────────────────────────

void showSnack(BuildContext context, String message, {bool error = false}) {
  final messenger = ScaffoldMessenger.maybeOf(context);
  messenger?.hideCurrentSnackBar();
  messenger?.showSnackBar(
    SnackBar(
      content: Text(message),
      behavior: SnackBarBehavior.floating,
      backgroundColor: error ? NexoraColors.danger : null,
    ),
  );
}

Future<bool> confirmDialog(
  BuildContext context, {
  required String title,
  String? message,
  required String confirmLabel,
  String cancelLabel = 'Cancel',
  bool danger = false,
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: message == null ? null : Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(cancelLabel)),
        FilledButton(
          style: FilledButton.styleFrom(
            minimumSize: const Size(96, 42),
            backgroundColor: danger ? NexoraColors.danger : null,
          ),
          onPressed: () => Navigator.pop(ctx, true),
          child: Text(confirmLabel),
        ),
      ],
    ),
  );
  return ok == true;
}

/// Runs a server action with a snack bar on success or failure. Returns true on success.
Future<bool> runAction(BuildContext context, Future<void> Function() action, {String? success}) async {
  try {
    await action();
    if (context.mounted && success != null) showSnack(context, success);
    return true;
  } catch (e) {
    if (context.mounted) showSnack(context, e.toString(), error: true);
    return false;
  }
}

// ───────────────────────── Layout pieces ─────────────────────────

/// Loading, error (with retry) and data states for a FutureProvider, in one place.
class AsyncView<T> extends StatelessWidget {
  final AsyncValue<T> value;
  final Widget Function(T data) builder;
  final VoidCallback onRetry;

  const AsyncView({super.key, required this.value, required this.builder, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return value.when(
      skipLoadingOnRefresh: true,
      skipLoadingOnReload: true,
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => ErrorState(error: e, onRetry: onRetry),
      data: builder,
    );
  }
}

class ErrorState extends ConsumerWidget {
  final Object error;
  final VoidCallback onRetry;
  const ErrorState({super.key, required this.error, required this.onRetry});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final api = error is ApiException ? error as ApiException : null;
    final icon = api?.isNetwork == true
        ? Icons.wifi_off_rounded
        : api?.isForbidden == true
            ? Icons.lock_outline
            : Icons.error_outline;
    return ListView(
      padding: const EdgeInsets.all(24),
      children: [
        const SizedBox(height: 40),
        Icon(icon, size: 48, color: NexoraColors.mutedText),
        const SizedBox(height: 12),
        Text(
          api?.isForbidden == true ? s.t('No access', 'គ្មានសិទ្ធិ') : s.t('Something went wrong', 'មានបញ្ហា'),
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 6),
        Text(error.toString(), textAlign: TextAlign.center, style: const TextStyle(color: NexoraColors.mutedText)),
        const SizedBox(height: 16),
        Center(
          child: OutlinedButton.icon(
            onPressed: onRetry,
            icon: const Icon(Icons.refresh),
            label: Text(s.t('Try again', 'ព្យាយាមម្ដងទៀត')),
          ),
        ),
      ],
    );
  }
}

class EmptyState extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? message;
  final Widget? action;
  const EmptyState({super.key, required this.icon, required this.title, this.message, this.action});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 40),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: NexoraColors.primaryBlue.withValues(alpha: 0.08),
              shape: BoxShape.circle,
            ),
            child: Icon(icon, size: 32, color: NexoraColors.primaryBlue),
          ),
          const SizedBox(height: 14),
          Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          if (message != null) ...[
            const SizedBox(height: 6),
            Text(message!, textAlign: TextAlign.center, style: const TextStyle(color: NexoraColors.mutedText)),
          ],
          if (action != null) ...[const SizedBox(height: 14), action!],
        ],
      ),
    );
  }
}

class SectionTitle extends StatelessWidget {
  final String text;
  final Widget? trailing;
  const SectionTitle(this.text, {super.key, this.trailing});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 18, 2, 8),
      child: Row(
        children: [
          Expanded(
            child: Text(text, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800, letterSpacing: 0.1)),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

class StatusPill extends StatelessWidget {
  final String label;
  final Color color;
  final IconData? icon;
  const StatusPill(this.label, {super.key, required this.color, this.icon});

  factory StatusPill.forStatus(String status, {Key? key, String? label}) =>
      StatusPill(label ?? humanize(status), key: key, color: statusColor(status));

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[Icon(icon, size: 12, color: color), const SizedBox(width: 4)],
          Text(label, style: TextStyle(color: color, fontSize: 11.5, fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }
}

class StatCard extends StatelessWidget {
  final String label;
  final String value;
  final IconData icon;
  final Color color;
  final String? hint;
  final VoidCallback? onTap;

  const StatCard({
    super.key,
    required this.label,
    required this.value,
    required this.icon,
    required this.color,
    this.hint,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: EdgeInsets.zero,
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(
                      color: color.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Icon(icon, color: color, size: 16),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText, fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (onTap != null) const Icon(Icons.chevron_right, size: 16, color: NexoraColors.mutedText),
                ],
              ),
              const SizedBox(height: 8),
              FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(value, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
              ),
              if (hint != null)
                Text(hint!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText)),
            ],
          ),
        ),
      ),
    );
  }
}

/// Columns for card grids: [phone] on phones, one more on small tablets, two more on large tablets/landscape.
int gridColumns(BuildContext context, {int phone = 2}) {
  final w = MediaQuery.sizeOf(context).width;
  return w >= 1000 ? phone + 2 : (w >= 600 ? phone + 1 : phone);
}

/// Grid of [StatCard]s that sizes itself to its content: two columns on a phone, more on a tablet.
class StatGrid extends StatelessWidget {
  final List<Widget> children;
  const StatGrid({super.key, required this.children});

  @override
  Widget build(BuildContext context) => AutoGrid(columns: gridColumns(context), children: children);
}

/// A grid whose rows are as tall as their tallest card, so cards never clip, whatever the language, phone width
/// or text size. Meant for a handful of cards (it does not scroll by itself).
class AutoGrid extends StatelessWidget {
  final int columns;
  final double spacing;
  final List<Widget> children;
  const AutoGrid({super.key, required this.columns, this.spacing = 10, required this.children});

  @override
  Widget build(BuildContext context) {
    final rows = <Widget>[];
    for (var i = 0; i < children.length; i += columns) {
      final cells = <Widget>[];
      for (var c = 0; c < columns; c++) {
        if (c > 0) cells.add(SizedBox(width: spacing));
        final k = i + c;
        cells.add(Expanded(child: k < children.length ? children[k] : const SizedBox.shrink()));
      }
      if (rows.isNotEmpty) rows.add(SizedBox(height: spacing));
      rows.add(IntrinsicHeight(child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: cells)));
    }
    return Column(mainAxisSize: MainAxisSize.min, children: rows);
  }
}

/// The coloured header card at the top of each role's home screen.
class HeroPanel extends StatelessWidget {
  final List<Color> colors;
  final Widget child;
  const HeroPanel({super.key, required this.colors, required this.child});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        gradient: LinearGradient(colors: colors, begin: Alignment.topLeft, end: Alignment.bottomRight),
        borderRadius: BorderRadius.circular(20),
      ),
      child: DefaultTextStyle.merge(style: const TextStyle(color: Colors.white), child: child),
    );
  }
}

class HeroChip extends StatelessWidget {
  final String label;
  final IconData? icon;
  const HeroChip(this.label, {super.key, this.icon});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.16),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[Icon(icon, size: 13, color: Colors.white), const SizedBox(width: 5)],
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600),
            ),
          ),
        ],
      ),
    );
  }
}

/// A list row card used across inbox, orders, requests.
class ActionTile extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String title;
  final String? subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;
  const ActionTile({
    super.key,
    required this.icon,
    required this.color,
    required this.title,
    this.subtitle,
    this.trailing,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        onTap: onTap,
        leading: Container(
          padding: const EdgeInsets.all(8),
          decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
          child: Icon(icon, color: color, size: 20),
        ),
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w700)),
        subtitle: subtitle == null ? null : Text(subtitle!, maxLines: 2, overflow: TextOverflow.ellipsis),
        trailing: trailing ?? (onTap != null ? const Icon(Icons.chevron_right) : null),
      ),
    );
  }
}

/// Label/value row for detail screens.
class InfoRow extends StatelessWidget {
  final String label;
  final String value;
  final bool bold;
  final Color? valueColor;
  const InfoRow(this.label, this.value, {super.key, this.bold = false, this.valueColor});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: Text(label, style: const TextStyle(color: NexoraColors.mutedText))),
          const SizedBox(width: 12),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.right,
              style: TextStyle(fontWeight: bold ? FontWeight.w800 : FontWeight.w600, color: valueColor),
            ),
          ),
        ],
      ),
    );
  }
}

/// Red count for something new that needs the person (new orders, a table waiting for food, an accepted quote).
class RedCount extends StatelessWidget {
  final int count;
  final Widget? child;
  const RedCount(this.count, {super.key, this.child});

  @override
  Widget build(BuildContext context) {
    final pill = Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      constraints: const BoxConstraints(minWidth: 22),
      decoration: BoxDecoration(color: NexoraColors.danger, borderRadius: BorderRadius.circular(11)),
      child: Text(count > 99 ? '99+' : '$count', textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w800)),
    );
    if (child == null) return count > 0 ? pill : const SizedBox.shrink();
    return Row(mainAxisSize: MainAxisSize.min, children: [if (count > 0) ...[pill, const SizedBox(width: 4)], child!]);
  }
}

/// Centers content with a clean max width on tablets & landscape displays while staying edge-to-edge on smartphones.
class CenteredPageBody extends StatelessWidget {
  final Widget child;
  final double maxWidth;
  const CenteredPageBody({super.key, required this.child, this.maxWidth = 1080});

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    if (width <= maxWidth) return child;
    return Align(
      alignment: Alignment.topCenter,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: maxWidth),
        child: child,
      ),
    );
  }
}

/// AutoBooks signature ledger table card — slate header with 2px cobalt underline, zebra rows & horizontal scroll on phones.
class AutoBooksTableCard extends StatelessWidget {
  final List<String> headers;
  final List<List<String>> rows;
  final Set<int> numericColumns;

  const AutoBooksTableCard({
    super.key,
    required this.headers,
    required this.rows,
    this.numericColumns = const {},
  });

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final border = isDark ? NexoraColors.borderDark : NexoraColors.borderLight;
    final zebra = isDark ? Colors.white.withValues(alpha: 0.03) : const Color(0xFFF8FAFC);

    return Card(
      clipBehavior: Clip.antiAlias,
      child: LayoutBuilder(
        builder: (context, constraints) => SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: ConstrainedBox(
            constraints: BoxConstraints(minWidth: constraints.maxWidth),
            child: Table(
              defaultVerticalAlignment: TableCellVerticalAlignment.middle,
              columnWidths: {
                for (var i = 0; i < headers.length; i++)
                  i: i == 1 ? const FlexColumnWidth(2.2) : const IntrinsicColumnWidth(),
              },
              children: [
                TableRow(
                  decoration: BoxDecoration(
                    color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9),
                    border: const Border(bottom: BorderSide(color: NexoraColors.primaryBlue, width: 2)),
                  ),
                  children: [
                    for (var i = 0; i < headers.length; i++)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                        child: Text(
                          headers[i].toUpperCase(),
                          textAlign: numericColumns.contains(i) ? TextAlign.right : TextAlign.left,
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 0.4,
                            color: isDark ? Colors.white70 : const Color(0xFF334155),
                          ),
                        ),
                      ),
                  ],
                ),
                for (var r = 0; r < rows.length; r++)
                  TableRow(
                    decoration: BoxDecoration(
                      color: r.isOdd ? zebra : Colors.transparent,
                      border: Border(bottom: BorderSide(color: border, width: 0.7)),
                    ),
                    children: [
                      for (var c = 0; c < headers.length; c++)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                          child: Text(
                            c < rows[r].length ? rows[r][c] : '',
                            textAlign: numericColumns.contains(c) ? TextAlign.right : TextAlign.left,
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: numericColumns.contains(c) ? FontWeight.w700 : FontWeight.w500,
                              fontFeatures: numericColumns.contains(c) ? const [FontFeature.tabularFigures()] : null,
                            ),
                          ),
                        ),
                    ],
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
