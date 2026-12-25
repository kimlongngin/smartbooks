// Dynamic forms: the field definitions the server publishes, and the same show/require/calculate rules the
// server applies (apps/api/src/lib/smartFormsEngine.ts), so the phone shows the right fields while typing.
// The server still checks everything again when the form is sent.
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';

class FieldOption {
  final String value;
  final String label;
  final String? labelKm;
  const FieldOption(this.value, this.label, this.labelKm);

  String text(bool km) => km && (labelKm?.isNotEmpty ?? false) ? labelKm! : label;
}

class FormFieldDef {
  final String key;
  final String label;
  final String? labelKm;
  final String? description;
  final String type;
  final bool required;
  final List<FieldOption> options;
  final List<FormFieldDef> subFields;
  final List<Map<String, dynamic>> showIf;
  final List<Map<String, dynamic>> requiredIf;
  final String? formula;
  final Map<String, dynamic> validation;
  final Object? defaultValue;

  const FormFieldDef({
    required this.key,
    required this.label,
    required this.type,
    this.labelKm,
    this.description,
    this.required = false,
    this.options = const [],
    this.subFields = const [],
    this.showIf = const [],
    this.requiredIf = const [],
    this.formula,
    this.validation = const {},
    this.defaultValue,
  });

  factory FormFieldDef.fromJson(Map<String, dynamic> j) {
    List<Map<String, dynamic>> rules(Object? v) =>
        v is List ? v.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : const [];
    final logic = j['conditionalLogic'] is Map ? Map<String, dynamic>.from(j['conditionalLogic'] as Map) : const {};
    final opts = j['options'] is List ? (j['options'] as List).whereType<Map>() : const <Map>[];
    final subs = j['subFields'] is List ? (j['subFields'] as List).whereType<Map>() : const <Map>[];
    return FormFieldDef(
      key: (j['fieldKey'] ?? '').toString(),
      label: (j['label'] ?? j['fieldKey'] ?? '').toString(),
      labelKm: j['labelKm']?.toString(),
      description: j['description']?.toString(),
      type: (j['fieldType'] ?? 'TEXT').toString(),
      required: j['required'] == true,
      options: [
        for (final o in opts)
          FieldOption((o['value'] ?? '').toString(), (o['label'] ?? o['value'] ?? '').toString(), o['labelKm']?.toString()),
      ],
      subFields: [for (final f in subs) FormFieldDef.fromJson(Map<String, dynamic>.from(f))],
      showIf: rules(logic['showIf']),
      requiredIf: rules(logic['requiredIf']),
      formula: j['calculationFormula']?.toString(),
      validation: j['validation'] is Map ? Map<String, dynamic>.from(j['validation'] as Map) : const {},
      defaultValue: j['defaultValue'],
    );
  }

  String text(bool km) => km && (labelKm?.isNotEmpty ?? false) ? labelKm! : label;

  bool get isNumber => const {'INTEGER', 'DECIMAL', 'CURRENCY_USD', 'CURRENCY_KHR'}.contains(type);
  bool get isText => const {'TEXT', 'LONG_TEXT', 'EMAIL', 'PHONE'}.contains(type);

  /// Kinds the phone cannot fill in (files, pictures, lookups into other data): they are done on the web.
  bool get webOnly => const {'FILE', 'IMAGE', 'LOOKUP'}.contains(type);

  /// Kinds that hold no value of their own.
  bool get noValue => type == 'CALCULATED' || type == 'CONDITIONAL_SECTION';

  String optionText(Object? value, bool km) {
    for (final o in options) {
      if (o.value == value?.toString()) return o.text(km);
    }
    return value?.toString() ?? '';
  }
}

List<FormFieldDef> parseFields(Object? raw) {
  if (raw is! List) return const [];
  return raw.whereType<Map>().map((e) => FormFieldDef.fromJson(Map<String, dynamic>.from(e))).where((f) => f.key.isNotEmpty).toList();
}

bool _empty(Object? v) => v == null || v == '' || (v is List && v.isEmpty);

num? _num(Object? v) {
  if (v is num) return v;
  if (v is bool) return v ? 1 : 0;
  return num.tryParse(v?.toString().trim() ?? '');
}

/// One show/require rule, as the server reads it.
bool evalCondition(Map<String, dynamic> rule, Map<String, dynamic> values) {
  final actual = values[rule['fieldKey']];
  final expected = rule['value'];
  String str(Object? v) => v == null ? '' : v.toString();
  bool cmp(bool Function(num a, num b) f) {
    final a = _num(actual), b = _num(expected);
    return a != null && b != null && f(a, b);
  }

  switch (rule['operator']) {
    case 'is_empty':
      return _empty(actual);
    case 'not_empty':
      return !_empty(actual);
    case 'equals':
      return str(actual) == str(expected);
    case 'not_equals':
      return str(actual) != str(expected);
    case 'gt':
      return cmp((a, b) => a > b);
    case 'gte':
      return cmp((a, b) => a >= b);
    case 'lt':
      return cmp((a, b) => a < b);
    case 'lte':
      return cmp((a, b) => a <= b);
    case 'contains':
      return str(actual).toLowerCase().contains(str(expected).toLowerCase());
    case 'in':
      final list = expected is List ? expected.map(str).toList() : str(expected).split(',').map((e) => e.trim()).toList();
      return list.contains(str(actual));
    default:
      return true;
  }
}

bool isVisible(FormFieldDef f, Map<String, dynamic> values) => f.showIf.every((r) => evalCondition(r, values));

bool isRequired(FormFieldDef f, Map<String, dynamic> values) {
  if (!isVisible(f, values)) return false;
  if (f.required) return true;
  return f.requiredIf.isNotEmpty && f.requiredIf.every((r) => evalCondition(r, values));
}

/// Safe arithmetic, the same grammar as the server: numbers, field names, + - * / ( ), SUM(rows.field), COUNT(rows).
num? evalFormula(String? formula, Map<String, dynamic> values) {
  if (formula == null || formula.trim().isEmpty) return null;
  try {
    final resolved = formula.replaceAllMapped(
      RegExp(r'\b(SUM|COUNT)\(\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*\)', caseSensitive: false),
      (m) {
        final target = m.group(2)!;
        if (m.group(1)!.toUpperCase() == 'COUNT') {
          final rows = values[target];
          return '${rows is List ? rows.length : 0}';
        }
        final parts = target.split('.');
        final rows = values[parts.first];
        if (rows is! List || parts.length < 2) return '0';
        num total = 0;
        for (final row in rows) {
          if (row is Map) total += _num(row[parts[1]]) ?? 0;
        }
        return '$total';
      },
    );
    final tokens = <Object>[]; // num | String (operator or name)
    var i = 0;
    while (i < resolved.length) {
      final ch = resolved[i];
      if (ch.trim().isEmpty) {
        i++;
      } else if (RegExp(r'[0-9.]').hasMatch(ch)) {
        final start = i;
        while (i < resolved.length && RegExp(r'[0-9.]').hasMatch(resolved[i])) {
          i++;
        }
        final n = num.tryParse(resolved.substring(start, i));
        if (n == null) return null;
        tokens.add(n);
      } else if ('+-*/()'.contains(ch)) {
        tokens.add(ch);
        i++;
      } else if (RegExp(r'[a-zA-Z_]').hasMatch(ch)) {
        final start = i;
        while (i < resolved.length && RegExp(r'[a-zA-Z0-9_.]').hasMatch(resolved[i])) {
          i++;
        }
        tokens.add('#${resolved.substring(start, i)}');
      } else {
        return null;
      }
    }
    var pos = 0;
    late num Function() expr;
    num primary() {
      if (pos >= tokens.length) return 0;
      final t = tokens[pos];
      if (t == '(') {
        pos++;
        final v = expr();
        if (pos < tokens.length && tokens[pos] == ')') pos++;
        return v;
      }
      if (t == '-') {
        pos++;
        return -primary();
      }
      if (t is num) {
        pos++;
        return t;
      }
      if (t is String && t.startsWith('#')) {
        pos++;
        return _num(values[t.substring(1)]) ?? 0;
      }
      return 0;
    }

    num term() {
      var left = primary();
      while (pos < tokens.length && (tokens[pos] == '*' || tokens[pos] == '/')) {
        final op = tokens[pos++];
        final right = primary();
        left = op == '*' ? left * right : (right == 0 ? 0 : left / right);
      }
      return left;
    }

    expr = () {
      var left = term();
      while (pos < tokens.length && (tokens[pos] == '+' || tokens[pos] == '-')) {
        final op = tokens[pos++];
        final right = term();
        left = op == '+' ? left + right : left - right;
      }
      return left;
    };
    final result = expr();
    if (!result.isFinite) return null;
    final rounded = (result * 10000).round() / 10000;
    return rounded == rounded.truncate() ? rounded.truncate() : rounded;
  } catch (_) {
    return null;
  }
}

/// What the person typed, turned into what the server expects: numbers as numbers, blanks left out,
/// table rows with their own sums worked out. Text that is not a number is sent as typed, so the server can say so.
Map<String, dynamic> buildValues(List<FormFieldDef> fields, Map<String, dynamic> raw) {
  Object? clean(FormFieldDef f, Object? v) {
    if (f.isNumber) {
      final text = v?.toString().trim() ?? '';
      if (text.isEmpty) return null;
      final n = num.tryParse(text.replaceAll(',', ''));
      if (n == null) return text;
      return f.type == 'INTEGER' && n == n.truncate() ? n.truncate() : n;
    }
    if (f.isText) {
      final text = v?.toString() ?? '';
      return text.trim().isEmpty ? null : text;
    }
    return v;
  }

  final out = <String, dynamic>{};
  for (final f in fields) {
    if (f.noValue || f.webOnly) continue;
    if (f.type == 'REPEATING_SECTION') {
      final rows = raw[f.key] is List ? raw[f.key] as List : const [];
      out[f.key] = [
        for (final row in rows.whereType<Map>())
          () {
            final r = <String, dynamic>{};
            for (final sf in f.subFields) {
              if (sf.noValue || sf.webOnly) continue;
              final v = clean(sf, row[sf.key]);
              if (v != null) r[sf.key] = v;
            }
            for (final sf in f.subFields.where((x) => x.type == 'CALCULATED')) {
              r[sf.key] = evalFormula(sf.formula, r);
            }
            return r;
          }(),
      ];
      continue;
    }
    final v = clean(f, raw[f.key]);
    if (v != null) out[f.key] = v;
  }
  return out;
}

/// The form's own calculated fields, worked out from [values] in order (later ones may use earlier ones).
Map<String, dynamic> computeAll(List<FormFieldDef> fields, Map<String, dynamic> values) {
  final merged = Map<String, dynamic>.from(values);
  final out = <String, dynamic>{};
  for (final f in fields.where((f) => f.type == 'CALCULATED')) {
    final v = evalFormula(f.formula, merged);
    out[f.key] = v;
    merged[f.key] = v;
  }
  return out;
}

/// Server field problems, by field, from a 422 answer.
Map<String, String> fieldErrors(Object error) {
  if (error is! ApiException || error.statusCode != 422) return const {};
  final list = error.body?['validationErrors'];
  if (list is! List) return const {};
  final out = <String, String>{};
  for (final e in list.whereType<Map>()) {
    final key = e['fieldKey']?.toString();
    if (key != null && !out.containsKey(key)) out[key] = (e['message'] ?? '').toString();
  }
  return out;
}

final formsHomeProvider = FutureProvider.autoDispose<Map<String, dynamic>>(
  (ref) => ref.watch(apiClientProvider).getJson('/mobile/forms'),
);

final formDetailProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>(
  (ref, id) => ref.watch(apiClientProvider).getJson('/mobile/forms/$id'),
);

final formSubmissionProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>(
  (ref, id) => ref.watch(apiClientProvider).getJson('/mobile/forms/submissions/$id'),
);
