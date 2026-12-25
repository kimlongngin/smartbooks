import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../data/forms_api.dart';

String _statusLabel(AppStrings s, String status) => switch (status) {
      'DRAFT' => s.t('Draft', 'សេចក្តីព្រាង'),
      'SUBMITTED' => s.t('Sent', 'បានផ្ញើ'),
      'PENDING_APPROVAL' => s.t('Waiting for approval', 'រង់ចាំអនុម័ត'),
      'APPROVED' => s.t('Approved', 'បានអនុម័ត'),
      'REJECTED' => s.t('Rejected', 'បានបដិសេធ'),
      'ARCHIVED' => s.t('Archived', 'បានរក្សាទុក'),
      _ => humanize(status),
    };

StatusPill _statusPill(AppStrings s, String status) => StatusPill(
      _statusLabel(s, status),
      color: status == 'PENDING_APPROVAL' ? NexoraColors.warning : statusColor(status),
    );

String _title(AppStrings s, Map<String, dynamic> m, [String key = 'title']) {
  final km = m.strOrNull('${key}Km');
  return s.isKm && km != null ? km : m.str(key, s.t('Form', 'ទម្រង់'));
}

final _numFmt = NumberFormat('#,##0.##');

// ───────────────────────── List: forms to fill in, and what I sent ─────────────────────────

class FormsScreen extends ConsumerWidget {
  const FormsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(formsHomeProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.modForms)),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(formsHomeProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(formsHomeProvider),
          builder: (data) {
            final forms = data.list('forms');
            final subs = data.list('submissions');
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 28),
              children: [
                SectionTitle(s.t('Forms to fill in', 'ទម្រង់ត្រូវបំពេញ')),
                if (forms.isEmpty)
                  EmptyState(
                    icon: Icons.assignment_outlined,
                    title: s.t('No forms yet', 'មិនទាន់មានទម្រង់'),
                    message: s.t('Forms your company publishes for you show up here.', 'ទម្រង់ដែលក្រុមហ៊ុនផ្សព្វផ្សាយសម្រាប់អ្នក នឹងបង្ហាញនៅទីនេះ។'),
                  ),
                for (final f in forms) _FormCard(form: f),
                if (subs.isNotEmpty) ...[
                  SectionTitle(s.t('What I sent', 'អ្វីដែលខ្ញុំបានផ្ញើ')),
                  Card(
                    child: Column(
                      children: [
                        for (final (i, sub) in subs.indexed) ...[
                          if (i > 0) const Divider(height: 1),
                          ListTile(
                            key: ValueKey('sub-${sub.str('id')}'),
                            leading: Icon(
                              sub.str('status') == 'DRAFT' ? Icons.edit_note_rounded : Icons.task_alt_rounded,
                              color: statusColor(sub.str('status')),
                            ),
                            title: Text(_title(s, sub, 'formTitle'), maxLines: 1, overflow: TextOverflow.ellipsis),
                            subtitle: Text(
                              fmtDateTime(sub.date('submittedAt') ?? sub.date('updatedAt') ?? sub.date('createdAt')),
                              style: const TextStyle(fontSize: 12),
                            ),
                            trailing: _statusPill(s, sub.str('status')),
                            onTap: () => context.push('/forms/submissions/${sub.str('id')}'),
                          ),
                        ],
                      ],
                    ),
                  ),
                ],
              ],
            );
          },
        ),
      ),
    );
  }
}

class _FormCard extends ConsumerWidget {
  final Map<String, dynamic> form;
  const _FormCard({required this.form});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final drafts = form.integer('drafts');
    final desc = s.isKm ? (form.strOrNull('descriptionKm') ?? form.strOrNull('description')) : form.strOrNull('description');
    return Card(
      key: ValueKey('form-${form.str('id')}'),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: () => context.push('/forms/${form.str('id')}'),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(
            children: [
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: const Color(0xFF14B8A6).withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(Icons.assignment_rounded, color: Color(0xFF14B8A6)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(_title(s, form), maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                    if (desc != null)
                      Text(desc, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                    const SizedBox(height: 4),
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          '${form.str('category', s.t('General', 'ទូទៅ'))} · ${s.t('${form.integer('fieldCount')} fields', '${form.integer('fieldCount')} ចំណុច')}',
                          style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                        ),
                        if (drafts > 0)
                          StatusPill(s.t('$drafts draft${drafts == 1 ? '' : 's'}', 'សេចក្តីព្រាង $drafts'), color: NexoraColors.warning),
                      ],
                    ),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right, color: NexoraColors.mutedText),
            ],
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── Fill in (new, or continue a draft) ─────────────────────────

class FormFillScreen extends ConsumerStatefulWidget {
  final String formId;
  final String? draftId;
  const FormFillScreen({super.key, required this.formId, this.draftId});

  @override
  ConsumerState<FormFillScreen> createState() => _FormFillScreenState();
}

class _FormFillScreenState extends ConsumerState<FormFillScreen> {
  final Map<String, dynamic> _raw = {};
  final Map<String, List<int>> _rowIds = {};
  int _nextRowId = 0;
  Map<String, String> _errors = {};
  String? _problem;
  String? _draftId;
  bool _ready = false;
  bool _sending = false;
  bool _dirty = false;

  @override
  void initState() {
    super.initState();
    _draftId = widget.draftId;
  }

  static String? _asInput(Object? v) => v == null ? null : (v is num ? _numFmt.format(v).replaceAll(',', '') : v.toString());

  void _load(List<FormFieldDef> fields, Map<String, dynamic>? draftValues) {
    for (final f in fields) {
      final v = draftValues != null ? draftValues[f.key] : f.defaultValue;
      if (f.type == 'REPEATING_SECTION') {
        final rows = v is List ? v.whereType<Map>().map((r) => Map<String, dynamic>.from(r)).toList() : <Map<String, dynamic>>[];
        for (final r in rows) {
          for (final sf in f.subFields.where((x) => x.isNumber)) {
            r[sf.key] = _asInput(r[sf.key]);
          }
        }
        _raw[f.key] = rows;
        _rowIds[f.key] = [for (var i = 0; i < rows.length; i++) _nextRowId++];
      } else if (v != null) {
        _raw[f.key] = f.isNumber ? _asInput(v) : (f.type == 'MULTISELECT' && v is List ? v.map((e) => e.toString()).toList() : v);
      }
    }
    _ready = true;
  }

  void _set(String key, Object? value) {
    setState(() {
      _raw[key] = value;
      _errors.remove(key);
      _dirty = true;
    });
  }

  void _setRow(String section, int i, String key, Object? value) {
    setState(() {
      (_raw[section] as List)[i][key] = value;
      _errors.remove(section);
      _dirty = true;
    });
  }

  Future<void> _send(List<FormFieldDef> fields, {required bool draft}) async {
    final s = AppStrings.of(ref);
    FocusScope.of(context).unfocus();
    setState(() {
      _sending = true;
      _problem = null;
      _errors = {};
    });
    try {
      final res = await ref.read(apiClientProvider).postJson(
        '/mobile/forms/${widget.formId}/submissions',
        data: {'values': buildValues(fields, _raw), 'isDraft': draft, 'draftId': ?_draftId},
      );
      final sub = res.obj('submission');
      ref.invalidate(formsHomeProvider);
      if (_draftId != null) ref.invalidate(formSubmissionProvider(_draftId!));
      if (!mounted) return;
      _dirty = false;
      if (draft) {
        setState(() => _draftId = sub.str('id'));
        showSnack(context, s.t('Draft saved. You can finish it later.', 'បានរក្សាសេចក្តីព្រាង។ អ្នកអាចបំពេញនៅពេលក្រោយ។'));
      } else {
        showSnack(
          context,
          sub.str('status') == 'PENDING_APPROVAL' ? s.t('Sent for approval', 'បានផ្ញើទៅអនុម័ត') : s.t('Form sent', 'បានផ្ញើទម្រង់'),
        );
        context.pushReplacement('/forms/submissions/${sub.str('id')}');
      }
    } catch (e) {
      if (!mounted) return;
      final errs = fieldErrors(e);
      setState(() {
        _errors = errs;
        _problem = errs.isEmpty
            ? e.toString()
            : s.t(
                errs.length == 1 ? 'Please fix 1 field.' : 'Please fix ${errs.length} fields.',
                'សូមកែ ${errs.length} ចំណុច។',
              );
      });
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final formAsync = ref.watch(formDetailProvider(widget.formId));
    final draftAsync = widget.draftId == null ? null : ref.watch(formSubmissionProvider(widget.draftId!));

    final error = formAsync.error ?? draftAsync?.error;
    final loading = formAsync.isLoading || (draftAsync?.isLoading ?? false);
    if (error != null || loading || !formAsync.hasValue) {
      return Scaffold(
        appBar: AppBar(title: Text(s.modForms)),
        body: error != null
            ? ErrorState(
                error: error,
                onRetry: () {
                  ref.invalidate(formDetailProvider(widget.formId));
                  if (widget.draftId != null) ref.invalidate(formSubmissionProvider(widget.draftId!));
                },
              )
            : const Center(child: CircularProgressIndicator()),
      );
    }

    final data = formAsync.value!;
    final form = data.obj('form');
    final fields = parseFields(data['fields']);
    final canSubmit = data['canSubmit'] != false;
    final allowDrafts = form['allowDrafts'] != false;
    if (!_ready) {
      final draft = draftAsync?.value?.obj('submission');
      _load(fields, draft == null ? null : Map<String, dynamic>.from(draft.obj('values')));
    }

    final values = buildValues(fields, _raw);
    final merged = {...values, ...computeAll(fields, values)};
    final shown = fields.where((f) => isVisible(f, merged)).toList();
    final hiddenErrors = _errors.entries.where((e) => !shown.any((f) => f.key == e.key)).map((e) => e.value).toList();

    return PopScope(
      canPop: !_dirty,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final leave = await confirmDialog(
          context,
          title: s.t('Leave this form?', 'ចាកចេញពីទម្រង់នេះ?'),
          message: allowDrafts
              ? s.t('What you typed is not saved. Save it as a draft to finish later.', 'អ្វីដែលអ្នកបានវាយមិនទាន់រក្សាទុកទេ។ រក្សាជាសេចក្តីព្រាង ដើម្បីបំពេញពេលក្រោយ។')
              : s.t('What you typed is not saved.', 'អ្វីដែលអ្នកបានវាយមិនទាន់រក្សាទុកទេ។'),
          confirmLabel: s.t('Leave', 'ចាកចេញ'),
          cancelLabel: s.t('Stay', 'នៅបន្ត'),
          danger: true,
        );
        if (leave && context.mounted) {
          setState(() => _dirty = false);
          Navigator.of(context).pop();
        }
      },
      child: Scaffold(
        appBar: AppBar(title: Text(_title(s, form), maxLines: 1, overflow: TextOverflow.ellipsis)),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            _FormHeader(form: form, draft: _draftId != null),
            if (!canSubmit)
              _Banner(
                icon: Icons.visibility_outlined,
                color: NexoraColors.mutedText,
                text: s.t('You can look at this form, but not send it.', 'អ្នកអាចមើលទម្រង់នេះ ប៉ុន្តែមិនអាចផ្ញើបានទេ។'),
              ),
            if (_problem != null)
              _Banner(
                key: const Key('form-problem'),
                icon: Icons.error_outline,
                color: NexoraColors.danger,
                text: [_problem!, ...hiddenErrors].join('\n'),
              ),
            for (final f in shown) _fieldWidget(s, f, merged),
          ],
        ),
        bottomNavigationBar: SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
            child: Row(
              children: [
                if (allowDrafts) ...[
                  Expanded(
                    child: OutlinedButton(
                      key: const Key('form-save-draft'),
                      onPressed: !canSubmit || _sending ? null : () => _send(fields, draft: true),
                      child: Text(s.t('Save draft', 'រក្សាព្រាង'), maxLines: 1, overflow: TextOverflow.ellipsis),
                    ),
                  ),
                  const SizedBox(width: 10),
                ],
                Expanded(
                  child: FilledButton(
                    key: const Key('form-send'),
                    onPressed: !canSubmit || _sending ? null : () => _send(fields, draft: false),
                    child: _sending
                        ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white))
                        : Text(
                            form['needsApproval'] == true ? s.t('Send for approval', 'ផ្ញើទៅអនុម័ត') : s.t('Send', 'ផ្ញើ'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _fieldWidget(AppStrings s, FormFieldDef f, Map<String, dynamic> merged) {
    final required = isRequired(f, merged);
    final error = _errors[f.key];
    final label = '${f.text(s.isKm)}${required ? ' *' : ''}';
    final pad = Padding(padding: const EdgeInsets.only(bottom: 14), child: _input(s, f, label, error, merged[f.key], (v) => _set(f.key, v), f.key));
    if (f.type == 'REPEATING_SECTION') return _rows(s, f, label, error);
    if (f.type == 'CONDITIONAL_SECTION') {
      return Padding(
        padding: const EdgeInsets.only(top: 6),
        child: SectionTitle(f.text(s.isKm)),
      );
    }
    return pad;
  }

  /// One input. [shown] is the worked-out value (for calculated fields); [raw] comes from what was typed.
  Widget _input(AppStrings s, FormFieldDef f, String label, String? error, Object? shown, ValueChanged<Object?> onChanged, String id,
      {Map<String, dynamic>? row}) {
    final raw = row != null ? row[f.key] : _raw[f.key];
    final help = f.description;
    final km = s.isKm;

    if (f.webOnly) {
      return _Labeled(
        label: label,
        error: error,
        help: help,
        child: Row(
          children: [
            const Icon(Icons.laptop_mac_rounded, size: 18, color: NexoraColors.mutedText),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                f.type == 'LOOKUP'
                    ? s.t('Pick this on the web app.', 'សូមជ្រើសរើសនេះនៅលើកម្មវិធីវេប។')
                    : s.t('Add files and pictures on the web app.', 'សូមបន្ថែមឯកសារ និងរូបភាពនៅលើកម្មវិធីវេប។'),
                style: const TextStyle(color: NexoraColors.mutedText),
              ),
            ),
          ],
        ),
      );
    }

    switch (f.type) {
      case 'CALCULATED':
        final v = row != null ? evalFormula(f.formula, buildRow(f, row)) : shown;
        return _Labeled(
          label: f.text(km),
          help: help,
          error: error,
          child: Text(
            v is num ? _numFmt.format(v) : '—',
            key: ValueKey('calc-$id'),
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
          ),
        );
      case 'DATE':
      case 'TIME':
        final isDate = f.type == 'DATE';
        final text = raw?.toString() ?? '';
        return InkWell(
          key: ValueKey('field-$id'),
          borderRadius: BorderRadius.circular(12),
          onTap: () async {
            if (isDate) {
              final picked = await showDatePicker(
                context: context,
                initialDate: DateTime.tryParse(text) ?? DateTime.now(),
                firstDate: DateTime(2000),
                lastDate: DateTime(2100),
              );
              if (picked != null) onChanged(isoDay(picked));
            } else {
              final parts = text.split(':');
              final picked = await showTimePicker(
                context: context,
                initialTime: parts.length >= 2
                    ? TimeOfDay(hour: int.tryParse(parts[0]) ?? 9, minute: int.tryParse(parts[1]) ?? 0)
                    : TimeOfDay.now(),
              );
              if (picked != null) {
                onChanged('${picked.hour.toString().padLeft(2, '0')}:${picked.minute.toString().padLeft(2, '0')}');
              }
            }
          },
          child: InputDecorator(
            decoration: InputDecoration(
              labelText: label,
              errorText: error,
              helperText: help,
              helperMaxLines: 3,
              errorMaxLines: 3,
              suffixIcon: Icon(isDate ? Icons.calendar_today_rounded : Icons.schedule_rounded, size: 20),
            ),
            isEmpty: text.isEmpty,
            child: Text(
              text.isEmpty ? '' : (isDate ? fmtDate(DateTime.tryParse(text)) : text),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        );
      case 'DROPDOWN':
        final current = f.options.any((o) => o.value == raw?.toString()) ? raw.toString() : null;
        return DropdownButtonFormField<String>(
          key: ValueKey('field-$id-$current'),
          isExpanded: true,
          initialValue: current,
          decoration: InputDecoration(labelText: label, errorText: error, helperText: help, helperMaxLines: 3, errorMaxLines: 3),
          items: [
            for (final o in f.options)
              DropdownMenuItem(value: o.value, child: Text(o.text(km), maxLines: 1, overflow: TextOverflow.ellipsis)),
          ],
          onChanged: onChanged,
        );
      case 'RADIO':
        return _Labeled(
          label: label,
          error: error,
          help: help,
          child: Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              for (final o in f.options)
                ChoiceChip(
                  key: ValueKey('field-$id-${o.value}'),
                  label: Text(o.text(km)),
                  selected: raw?.toString() == o.value,
                  onSelected: (on) => onChanged(on ? o.value : null),
                ),
            ],
          ),
        );
      case 'MULTISELECT':
        final picked = raw is List ? raw.map((e) => e.toString()).toList() : <String>[];
        return _Labeled(
          label: label,
          error: error,
          help: help,
          child: Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              for (final o in f.options)
                FilterChip(
                  key: ValueKey('field-$id-${o.value}'),
                  label: Text(o.text(km)),
                  selected: picked.contains(o.value),
                  onSelected: (on) => onChanged(on ? [...picked, o.value] : picked.where((x) => x != o.value).toList()),
                ),
            ],
          ),
        );
      case 'CHECKBOX':
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            CheckboxListTile(
              key: ValueKey('field-$id'),
              value: raw == true,
              onChanged: (v) => onChanged(v == true),
              title: Text(label),
              subtitle: help == null ? null : Text(help, style: const TextStyle(fontSize: 12)),
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: EdgeInsets.zero,
              dense: true,
            ),
            if (error != null) Text(error, style: const TextStyle(color: NexoraColors.danger, fontSize: 12)),
          ],
        );
      default:
        // TEXT, LONG_TEXT, EMAIL, PHONE and the number kinds.
        final isInt = f.type == 'INTEGER';
        return TextFormField(
          key: ValueKey('field-$id'),
          initialValue: raw?.toString(),
          onChanged: onChanged,
          maxLines: f.type == 'LONG_TEXT' ? 4 : 1,
          minLines: 1,
          textInputAction: f.type == 'LONG_TEXT' ? TextInputAction.newline : TextInputAction.next,
          keyboardType: switch (f.type) {
            'EMAIL' => TextInputType.emailAddress,
            'PHONE' => TextInputType.phone,
            'LONG_TEXT' => TextInputType.multiline,
            _ when f.isNumber => TextInputType.numberWithOptions(decimal: !isInt, signed: true),
            _ => TextInputType.text,
          },
          decoration: InputDecoration(
            labelText: label,
            errorText: error,
            helperText: help,
            helperMaxLines: 3,
            errorMaxLines: 3,
            prefixText: switch (f.type) {
              'CURRENCY_USD' => '\$ ',
              'CURRENCY_KHR' => '៛ ',
              _ => null,
            },
          ),
        );
    }
  }

  /// A table row with its typed numbers read as numbers, for the row's own calculated fields.
  Map<String, dynamic> buildRow(FormFieldDef calc, Map<String, dynamic> row) {
    final out = <String, dynamic>{};
    for (final e in row.entries) {
      out[e.key] = num.tryParse(e.value?.toString().replaceAll(',', '') ?? '') ?? e.value;
    }
    return out;
  }

  Widget _rows(AppStrings s, FormFieldDef f, String label, String? error) {
    final rows = (_raw[f.key] as List?)?.cast<Map<String, dynamic>>() ?? <Map<String, dynamic>>[];
    _raw[f.key] = rows;
    final ids = _rowIds.putIfAbsent(f.key, () => []);
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(label, style: const TextStyle(fontWeight: FontWeight.w800)),
              if (f.description != null)
                Text(f.description!, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
              if (error != null) Text(error, style: const TextStyle(color: NexoraColors.danger, fontSize: 12)),
              for (var i = 0; i < rows.length; i++)
                Container(
                  key: ValueKey('row-${f.key}-${ids[i]}'),
                  margin: const EdgeInsets.only(top: 10),
                  padding: const EdgeInsets.fromLTRB(12, 4, 4, 4),
                  decoration: BoxDecoration(
                    border: Border.all(color: NexoraColors.borderLight),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              s.t('Row ${i + 1}', 'ជួរ ${i + 1}'),
                              style: const TextStyle(fontWeight: FontWeight.w700, color: NexoraColors.mutedText),
                            ),
                          ),
                          IconButton(
                            tooltip: s.t('Remove row', 'លុបជួរ'),
                            icon: const Icon(Icons.delete_outline, color: NexoraColors.danger),
                            onPressed: () => setState(() {
                              rows.removeAt(i);
                              ids.removeAt(i);
                              _dirty = true;
                            }),
                          ),
                        ],
                      ),
                      for (final sf in f.subFields)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 10, right: 8),
                          child: _input(
                            s,
                            sf,
                            '${sf.text(s.isKm)}${sf.required ? ' *' : ''}',
                            null,
                            null,
                            (v) => _setRow(f.key, i, sf.key, v),
                            '${f.key}-${ids[i]}-${sf.key}',
                            row: rows[i],
                          ),
                        ),
                    ],
                  ),
                ),
              const SizedBox(height: 10),
              Align(
                alignment: Alignment.centerLeft,
                child: OutlinedButton.icon(
                  key: ValueKey('add-row-${f.key}'),
                  onPressed: () => setState(() {
                    rows.add(<String, dynamic>{});
                    ids.add(_nextRowId++);
                    _dirty = true;
                  }),
                  icon: const Icon(Icons.add),
                  label: Text(s.t('Add row', 'បន្ថែមជួរ')),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _FormHeader extends ConsumerWidget {
  final Map<String, dynamic> form;
  final bool draft;
  const _FormHeader({required this.form, required this.draft});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final desc = s.isKm ? (form.strOrNull('descriptionKm') ?? form.strOrNull('description')) : form.strOrNull('description');
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (desc != null) Text(desc, style: const TextStyle(color: NexoraColors.mutedText)),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              if (draft) StatusPill(s.t('Continuing a draft', 'កំពុងបន្តសេចក្តីព្រាង'), color: NexoraColors.warning, icon: Icons.edit_note_rounded),
              if (form['needsApproval'] == true)
                StatusPill(s.t('Needs approval', 'ត្រូវការអនុម័ត'), color: NexoraColors.accentPurple, icon: Icons.verified_outlined),
              StatusPill(s.t('* required', '* ចាំបាច់'), color: NexoraColors.mutedText),
            ],
          ),
        ],
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String text;
  const _Banner({super.key, required this.icon, required this.color, required this.text});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(12)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: color, size: 20),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: TextStyle(color: color, fontWeight: FontWeight.w600))),
        ],
      ),
    );
  }
}

/// A label above an input that is not a text box (chips, read-only values).
class _Labeled extends StatelessWidget {
  final String label;
  final String? error;
  final String? help;
  final Widget child;
  const _Labeled({required this.label, required this.child, this.error, this.help});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13, color: NexoraColors.mutedText)),
        const SizedBox(height: 6),
        child,
        if (help != null) ...[
          const SizedBox(height: 4),
          Text(help!, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
        ],
        if (error != null) ...[
          const SizedBox(height: 4),
          Text(error!, style: const TextStyle(color: NexoraColors.danger, fontSize: 12)),
        ],
      ],
    );
  }
}

// ───────────────────────── One submission: what I sent and where it is ─────────────────────────

class FormSubmissionScreen extends ConsumerWidget {
  final String id;
  const FormSubmissionScreen({super.key, required this.id});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(formSubmissionProvider(id));
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Submission', 'ការដាក់ស្នើ'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(formSubmissionProvider(id).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(formSubmissionProvider(id)),
          builder: (data) {
            final sub = data.obj('submission');
            final form = sub.obj('form');
            final fields = parseFields(sub['fields']);
            final values = {...sub.obj('values'), ...sub.obj('computedValues')};
            final status = sub.str('status');
            final history = sub.list('history');
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
              children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(
                              child: Text(_title(s, form), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
                            ),
                            const SizedBox(width: 8),
                            _statusPill(s, status),
                          ],
                        ),
                        const SizedBox(height: 8),
                        InfoRow(s.t('Started', 'ចាប់ផ្តើម'), fmtDateTime(sub.date('createdAt'))),
                        if (sub.date('submittedAt') != null) InfoRow(s.t('Sent', 'បានផ្ញើ'), fmtDateTime(sub.date('submittedAt'))),
                        InfoRow(s.t('Form version', 'កំណែទម្រង់'), 'v${form.integer('version')}'),
                      ],
                    ),
                  ),
                ),
                if (sub['canContinue'] == true) ...[
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    key: const Key('form-continue'),
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)),
                    onPressed: () => context.pushReplacement('/forms/${form.str('id')}?draft=$id'),
                    icon: const Icon(Icons.edit_note_rounded),
                    label: Text(s.t('Continue this draft', 'បន្តសេចក្តីព្រាងនេះ')),
                  ),
                ],
                SectionTitle(s.t('Answers', 'ចម្លើយ')),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (final f in fields.where((f) => f.type != 'CONDITIONAL_SECTION'))
                          if (f.type == 'REPEATING_SECTION')
                            _RowsAnswer(field: f, rows: values[f.key])
                          else if (values[f.key] != null || f.required)
                            InfoRow(f.text(s.isKm), _answer(s, f, values[f.key])),
                      ],
                    ),
                  ),
                ),
                if (history.isNotEmpty) ...[
                  SectionTitle(s.t('History', 'ប្រវត្តិ')),
                  Card(
                    child: Column(
                      children: [
                        for (final h in history)
                          ListTile(
                            dense: true,
                            leading: Icon(Icons.circle, size: 10, color: statusColor(h.str('action'))),
                            title: Text('${humanize(h.str('action'))} · ${h.str('actorName')}'),
                            subtitle: Text(
                              [fmtDateTime(h.date('createdAt')), if (h.strOrNull('comment') != null) h.str('comment')].join('\n'),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ],
            );
          },
        ),
      ),
    );
  }
}

String _answer(AppStrings s, FormFieldDef f, Object? v) {
  if (v == null || v == '' || (v is List && v.isEmpty)) return '—';
  switch (f.type) {
    case 'CHECKBOX':
      return v == true ? s.t('Yes', 'បាទ/ចាស') : s.t('No', 'ទេ');
    case 'DROPDOWN':
    case 'RADIO':
      return f.optionText(v, s.isKm);
    case 'MULTISELECT':
      return v is List ? v.map((x) => f.optionText(x, s.isKm)).join(', ') : f.optionText(v, s.isKm);
    case 'CURRENCY_USD':
      return v is num ? fmtMoney(v) : v.toString();
    case 'CURRENCY_KHR':
      return v is num ? fmtMoney(v, 'KHR') : v.toString();
    case 'DATE':
      final d = DateTime.tryParse(v.toString());
      return d == null ? v.toString() : fmtDate(d);
    default:
      return v is num ? _numFmt.format(v) : v.toString();
  }
}

class _RowsAnswer extends ConsumerWidget {
  final FormFieldDef field;
  final Object? rows;
  const _RowsAnswer({required this.field, required this.rows});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final list = rows is List ? (rows as List).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : const <Map<String, dynamic>>[];
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(field.text(s.isKm), style: const TextStyle(fontWeight: FontWeight.w700)),
          if (list.isEmpty) const Text('—', style: TextStyle(color: NexoraColors.mutedText)),
          for (final (i, r) in list.indexed)
            Container(
              margin: const EdgeInsets.only(top: 6),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                border: Border.all(color: NexoraColors.borderLight),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(s.t('Row ${i + 1}', 'ជួរ ${i + 1}'), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                  for (final sf in field.subFields) InfoRow(sf.text(s.isKm), _answer(s, sf, r[sf.key])),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
