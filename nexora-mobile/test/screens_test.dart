// Opens every screen of the app, for each role, in English and Khmer, on a small and a regular phone, with the
// exact responses the real server gives (test/fixtures/server_responses.json, recorded by the API test
// tests/integration/mobile-roles.test.ts with MOBILE_FIXTURES_OUT set). A screen passes when it shows its data with
// no exception, no layout overflow and no error message. Then the sell flow is driven end to end.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_business/core/l10n/app_strings.dart';
import 'package:nexora_business/core/network/api_client.dart';
import 'package:nexora_business/core/router/app_router.dart';
import 'package:nexora_business/core/storage/secure_storage.dart';
import 'package:nexora_business/features/auth/domain/auth_models.dart';
import 'package:nexora_business/features/auth/presentation/auth_provider.dart';
import 'package:nexora_business/features/forms/data/forms_api.dart';
import 'package:nexora_business/features/pos/data/cart.dart';
import 'package:nexora_business/features/products/data/products_api.dart';
import 'package:nexora_business/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

final Map<String, dynamic> fixtures =
    jsonDecode(File('test/fixtures/server_responses.json').readAsStringSync()) as Map<String, dynamic>;

class FakeStorage extends SecureStorageService {
  final Map<String, String> values;
  FakeStorage(this.values);

  @override
  Future<String?> getAccessToken() async => values['token'];
  @override
  Future<void> saveAccessToken(String token) async => values['token'] = token;
  @override
  Future<String?> getCompanyId() async => values['company'];
  @override
  Future<void> saveCompanyId(String companyId) async => values['company'] = companyId;
  @override
  Future<String?> getApiBaseUrl() async => values['api'];
  @override
  Future<void> saveApiBaseUrl(String url) async => values['api'] = url;
  @override
  Future<bool> isBiometricEnabled() async => false;
  @override
  Future<void> setBiometricEnabled(bool enabled) async {}
  @override
  Future<void> clearSession() async => values.remove('token');
}

/// Answers the app's calls with the recorded server responses for one role.
class FakeServer implements HttpClientAdapter {
  final Map<String, dynamic> routes;
  final List<RequestOptions> calls = [];
  final Set<String> missing = {};
  final Map<String, Map<String, dynamic>> overrides = {};
  bool offline = false;

  FakeServer(String role) : routes = Map<String, dynamic>.from(fixtures['roles'][role] as Map);

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    calls.add(o);
    if (offline) throw DioException.connectionError(requestOptions: o, reason: 'offline');
    final key = '${o.method} ${o.path.split('?').first}';
    final hit = overrides[key] ?? routes[key] as Map<String, dynamic>?;
    if (hit == null) {
      missing.add(key);
      return _json(o.method == 'GET' ? 404 : 200, o.method == 'GET' ? {'error': 'Not recorded: $key'} : <String, dynamic>{});
    }
    return _json(hit['status'] as int, hit['body']);
  }

  ResponseBody _json(int status, Object? body) => ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
        },
      );

  @override
  void close({bool force = false}) {}
}

class Harness {
  final ProviderContainer container;
  final FakeServer server;
  Harness(this.container, this.server);

  EffectivePermissions get perms => container.read(authProvider).bootstrap!.permissions;
}

Future<void> settle(WidgetTester tester, [int frames = 12]) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 60));
  }
}

Future<Harness> launch(WidgetTester tester, String role, {String lang = 'en', Size size = const Size(390, 844)}) async {
  tester.view.physicalSize = size * 3;
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  SharedPreferences.setMockInitialValues({});
  final server = FakeServer(role);
  final storage = FakeStorage({'token': 'test-token', 'company': fixtures['companyId'] as String, 'api': 'http://127.0.0.1:4000/api/v1'});
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        secureStorageProvider.overrideWithValue(storage),
        localeProvider.overrideWith((ref) => Locale(lang)),
        apiClientProvider.overrideWith((ref) {
          final api = ApiClient(ref.watch(secureStorageProvider));
          api.dio.httpClientAdapter = server;
          api.dio.transformer = SyncTransformer();
          return api;
        }),
      ],
      child: const NexoraBusinessApp(),
    ),
  );
  await settle(tester);
  final container = ProviderScope.containerOf(tester.element(find.byType(NexoraBusinessApp)));
  expect(container.read(authProvider).status, AuthStatus.authenticated, reason: 'signed in from the saved session');
  return Harness(container, server);
}

Future<void> open(WidgetTester tester, Harness h, String path) async {
  h.container.read(appRouterProvider).go(path);
  await settle(tester);
}

/// Fails on a crash, an overflow, or an error/no-access message on screen.
void expectHealthy(WidgetTester tester, String where) {
  final err = tester.takeException();
  expect(err, isNull, reason: '$where threw: $err');
  for (final bad in ['Something went wrong', 'មានបញ្ហា', 'No access', 'គ្មានសិទ្ធិ']) {
    expect(find.text(bad), findsNothing, reason: '$where shows "$bad"');
  }
  expect(find.textContaining('Not recorded'), findsNothing, reason: '$where called an unrecorded endpoint');
  expect(find.byWidgetPredicate((w) => w is CircularProgressIndicator && w.value == null), findsNothing, reason: '$where is still loading');
}

String get _productId => fixtures['productId'] as String;
String get _orderId => fixtures['orderId'] as String;
String get _convId => fixtures['conversationId'] as String;
String get _formId => fixtures['formId'] as String;
String get _submissionId => fixtures['submissionId'] as String;
String get _draftId => fixtures['draftId'] as String;
Map<String, dynamic> _staffMember(String name) => Map<String, dynamic>.from(
      (fixtures['roles']['owner']['GET /mobile/staff']['body']['staff'] as List).firstWhere((m) => m['name'] == name) as Map,
    );

List<String> screensFor(String role) => [
      '/home',
      '/more',
      '/tasks',
      '/assistant',
      '/forms',
      '/forms/$_formId',
      if (role == 'seller') ...['/forms/submissions/$_submissionId', '/forms/submissions/$_draftId', '/forms/$_formId?draft=$_draftId'],
      '/inbox',
      '/inbox/$_convId',
      '/orders',
      '/orders/$_orderId',
      '/pos',
      '/products',
      '/products/$_productId',
      '/finance',
      '/finance/receivables',
      '/finance/receivables?tab=ap',
      '/finance/payments',
      '/finance/close',
      '/reports',
      '/admin/staff',
      if (role == 'owner') ...['/admin/staff/${_staffMember('Mobile seller')['memberId']}', '/admin/staff/${_staffMember('Mobile owner')['memberId']}'],
      if (role != 'employee') '/approvals', // a plain employee is not a supervisor in the recorded data
      '/me/attendance',
      '/me/leave',
      '/me/payslips',
    ];

void main() {
  const roles = {
    'owner': [Persona.owner, Persona.sales, Persona.accountant],
    'seller': [Persona.sales],
    'accountant': [Persona.accountant],
    'employee': [Persona.employee],
  };

  group('Every screen, every role', () {
    for (final entry in roles.entries) {
      for (final lang in ['en', 'km']) {
        for (final size in const [Size(390, 844), Size(320, 640)]) {
          testWidgets('${entry.key} · $lang · ${size.width.toInt()}px', (tester) async {
            final h = await launch(tester, entry.key, lang: lang, size: size);
            expect(h.perms.personas, entry.value);
            var opened = 0;
            for (final persona in entry.value) {
              await h.container.read(personaChoiceProvider.notifier).choose(persona);
              await open(tester, h, '/home');
              expectHealthy(tester, '${entry.key}/${persona.code} home');
            }
            for (final path in screensFor(entry.key)) {
              if (!canOpen(path.split('?').first, h.perms)) continue;
              await open(tester, h, path);
              expectHealthy(tester, '${entry.key} $path');
              opened++;
            }
            expect(opened, greaterThan(5));
            expect(h.server.missing, isEmpty, reason: 'the app called endpoints with no recorded response');
            await tester.pumpWidget(const SizedBox());
            await settle(tester, 2);
          });
        }
      }
    }
  });

  group('Products', () {
    testWidgets('shows pictures, prices and stock, and searches on the server', (tester) async {
      final h = await launch(tester, 'seller');
      await open(tester, h, '/products');
      expect(find.text('Iced Lemon Tea'), findsOneWidget);
      expect(find.text('\$2.50'), findsWidgets); // price after the standing discount
      expect(find.text('\$3.00'), findsWidgets); // struck-through list price
      expect(find.textContaining('in stock'), findsWidgets); // stock badge
      expect(find.text('Drinks'), findsOneWidget); // category chip

      await tester.enterText(find.byKey(const Key('product-search')), 'lemon');
      await settle(tester, 10);
      final search = h.server.calls.lastWhere((c) => c.path == '/mobile/products');
      expect(search.queryParameters['q'], 'lemon');

      await tester.tap(find.text('Drinks'));
      await settle(tester);
      expect(h.server.calls.last.queryParameters['categoryId'], isNotNull);
      expectHealthy(tester, 'products search');

      await tester.tap(find.text('Iced Lemon Tea').first);
      await settle(tester);
      expect(find.text('Fresh every morning'), findsOneWidget);
      expect(find.text('Large'), findsOneWidget);
      expectHealthy(tester, 'product detail');
    });

    test('pictures resolve against the configured server', () {
      const base = 'http://192.168.1.4:4000/api/v1';
      expect(resolveMediaUrl(base, '/api/v1/public/commerce/media/c/x.jpg'), 'http://192.168.1.4:4000/api/v1/public/commerce/media/c/x.jpg');
      expect(resolveMediaUrl('https://api.nexora.kh/api/v1', '/api/v1/m/a.png'), 'https://api.nexora.kh/api/v1/m/a.png');
      expect(resolveMediaUrl(base, 'https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
      expect(resolveMediaUrl(base, null), isNull);
      expect(resolveMediaUrl(base, '  '), isNull);
      expect(resolveMediaUrl(base, 'data:image/png;base64,xx'), isNull);
    });

    test('reads a product, including old responses without the new fields', () {
      final p = Product.fromJson({'id': 'a', 'name': 'Old', 'sku': 'S', 'price': 4, 'stockQty': 2});
      expect(p.listPrice, 4);
      expect(p.availableQty, 2);
      expect(p.hasDiscount, isFalse);
      expect(p.imageUrl, isNull);
      expect(p.maxQty, 2);
    });
  });

  group('Cart', () {
    Product prod({String id = 'p1', double price = 2.5, int available = 3, String currency = 'USD', bool track = true}) => Product(
          id: id,
          name: id,
          sku: id,
          price: price,
          listPrice: price,
          currency: currency,
          availableQty: available,
          stockQty: available,
          trackInventory: track,
          canSell: !track || available > 0,
          stockStatus: available > 0 ? 'IN' : 'OUT',
          variants: const [ProductVariant(index: 0, label: 'Large', sku: 'L', price: 3.5)],
        );

    test('totals, VAT and the checkout body', () {
      var cart = Cart(taxRatePct: 10);
      cart = cart.add(prod())!.add(prod(), variant: prod().variants.first)!.add(prod())!;
      expect(cart.count, 3);
      expect(cart.subtotal, 8.5);
      expect(cart.tax, 0.85);
      expect(cart.total, 9.35);
      final body = cart.checkoutPayload(method: 'CASH', tendered: 10);
      expect(body['idempotencyKey'], cart.saleKey);
      expect(body['taxRatePct'], 10);
      expect(body['payment'], {'method': 'CASH', 'tendered': 10.0, 'reference': null});
      expect(body['items'], [
        {'productId': 'p1', 'quantity': 2},
        {'productId': 'p1', 'quantity': 1, 'variantSku': 'L'},
      ]);
      expect(cart.checkoutPayload()['payment'], isNull);
    });

    test('keeps one key per sale, and stops at the stock available', () {
      final p = prod(available: 2);
      final cart = Cart().add(p)!.add(p)!;
      expect(cart.add(p), isNull);
      expect(cart.addProblem(p), 'STOCK');
      expect(cart.setQty(cart.lines.first.key, 9).count, 2);
      expect(cart.setQty(cart.lines.first.key, 1).saleKey, cart.saleKey);
      expect(cart.setQty(cart.lines.first.key, 0).isEmpty, isTrue);
      expect(Cart().addProblem(prod(available: 0)), 'OUT');
      expect(Cart().add(prod())!.addProblem(prod(id: 'k', currency: 'KHR')), 'CURRENCY');
      expect(Cart().add(prod(track: false, available: 0), qty: 50), isNotNull);
    });
  });

  group('Forms', () {
    final fields = parseFields(fixtures['roles']['seller']['GET /mobile/forms/$_formId']['body']['fields']);

    test('shows, requires and calculates like the server', () {
      final why = fields.firstWhere((f) => f.key == 'why');
      expect(isVisible(why, {'kind': 'new'}), isFalse);
      expect(isVisible(why, {'kind': 'old'}), isTrue);
      expect(isRequired(why, {'kind': 'old'}), isTrue);
      expect(isRequired(why, {'kind': 'new'}), isFalse);
      expect(computeAll(fields, {'qty': 2, 'price': 10}), {'total': 20});
      expect(evalFormula('(a + b) * 2 - c / 4', {'a': 1, 'b': '2', 'c': 2}), 5.5);
      expect(evalFormula('SUM(items.amount) + COUNT(items)', {
        'items': [
          {'amount': 2.5},
          {'amount': '4'},
        ],
      }), 8.5);
      expect(evalFormula('x / 0', {'x': 3}), 0);
      expect(evalFormula('2 ^ 3', {}), isNull);
      expect(evalCondition({'fieldKey': 'n', 'operator': 'gte', 'value': '5'}, {'n': 5}), isTrue);
      expect(evalCondition({'fieldKey': 'k', 'operator': 'in', 'value': 'a, b'}, {'k': 'b'}), isTrue);
      expect(evalCondition({'fieldKey': 't', 'operator': 'is_empty'}, {'t': <String>[]}), isTrue);
    });

    test('sends numbers as numbers and leaves blanks out', () {
      final v = buildValues(fields, {'shop': '  ', 'qty': '3', 'price': '2.50', 'tags': ['phone'], 'ok': false, 'total': 99, 'visit_date': '2026-12-11'});
      expect(v, {'qty': 3, 'price': 2.5, 'tags': ['phone'], 'ok': false, 'visit_date': '2026-12-11'});
      expect(buildValues(fields, {'qty': 'two'})['qty'], 'two', reason: 'the server says what is wrong');
      final table = parseFields([
        {
          'fieldKey': 'items', 'label': 'Items', 'fieldType': 'REPEATING_SECTION', 'position': 0,
          'subFields': [
            {'fieldKey': 'q', 'label': 'Qty', 'fieldType': 'INTEGER', 'position': 0},
            {'fieldKey': 'p', 'label': 'Price', 'fieldType': 'DECIMAL', 'position': 1},
            {'fieldKey': 'line', 'label': 'Line', 'fieldType': 'CALCULATED', 'calculationFormula': 'q * p', 'position': 2},
          ],
        },
      ]);
      expect(buildValues(table, {
        'items': [
          {'q': '2', 'p': '1.5'},
        ],
      }), {
        'items': [
          {'q': 2, 'p': 1.5, 'line': 3},
        ],
      });
    });

    testWidgets('fills in a form: questions appear as you answer, totals work out, server problems show on the field', (tester) async {
      final h = await launch(tester, 'seller');
      await open(tester, h, '/forms');
      expect(find.byKey(ValueKey('form-$_formId')), findsOneWidget);
      expect(find.text('What I sent'), findsOneWidget);
      expect(find.text('1 draft'), findsOneWidget);
      await tester.tap(find.byKey(ValueKey('form-$_formId')));
      await settle(tester);
      expectHealthy(tester, 'form fill');

      expect(find.text('Why did they come back?'), findsNothing);
      await tester.enterText(find.byKey(const ValueKey('field-shop')), 'Toul Kork branch');
      await tester.tap(find.byKey(const ValueKey('field-kind-null')));
      await settle(tester, 6);
      await tester.tap(find.text('Returning').last);
      await settle(tester, 6);
      expect(find.text('Why did they come back? *'), findsOneWidget, reason: 'shown and required once "Returning" is picked');

      await tester.enterText(find.byKey(const ValueKey('field-qty')), '2');
      await tester.enterText(find.byKey(const ValueKey('field-price')), '10');
      await settle(tester, 3);
      expect(tester.widget<Text>(find.byKey(const ValueKey('calc-total'))).data, '20');

      h.server.overrides['POST /mobile/forms/$_formId/submissions'] =
          Map<String, dynamic>.from(fixtures['roles']['seller']['POST /mobile/forms/submissions#422'] as Map);
      await tester.ensureVisible(find.byKey(const Key('form-send')));
      await tester.tap(find.byKey(const Key('form-send')));
      await settle(tester);
      final sent = h.server.calls.lastWhere((c) => c.method == 'POST').data as Map<String, dynamic>;
      expect(sent['isDraft'], isFalse);
      expect(sent.containsKey('draftId'), isFalse);
      expect(sent['values'], {'shop': 'Toul Kork branch', 'kind': 'old', 'qty': 2, 'price': 10});
      expect(find.text('Why did they come back? is required'), findsOneWidget);
      expect(find.byKey(const Key('form-problem')), findsOneWidget);
      expect(tester.takeException(), isNull);

      h.server.overrides['POST /mobile/forms/$_formId/submissions'] = {
        'status': 201,
        'body': {
          'submission': {'id': _submissionId, 'status': 'SUBMITTED'},
        },
      };
      await tester.enterText(find.byKey(const ValueKey('field-why')), 'Good service');
      await tester.tap(find.byKey(const Key('form-send')));
      await settle(tester);
      expect(find.text('Answers'), findsOneWidget, reason: 'goes on to what was sent');
      expect(find.text('Toul Kork branch'), findsOneWidget);
      expectHealthy(tester, 'submission detail');
    });

    testWidgets('continues a saved draft and saves it in place', (tester) async {
      final h = await launch(tester, 'seller');
      await open(tester, h, '/forms/submissions/$_draftId');
      expect(find.text('Draft'), findsOneWidget);
      await tester.tap(find.byKey(const Key('form-continue')));
      await settle(tester);
      expect(find.text('Russian market stall'), findsOneWidget, reason: 'the draft is filled back in');
      expect(find.text('Continuing a draft'), findsOneWidget);
      h.server.overrides['POST /mobile/forms/$_formId/submissions'] = {
        'status': 201,
        'body': {
          'submission': {'id': _draftId, 'status': 'DRAFT'},
        },
      };
      await tester.tap(find.byKey(const Key('form-save-draft')));
      await settle(tester);
      final sent = h.server.calls.lastWhere((c) => c.method == 'POST').data as Map<String, dynamic>;
      expect(sent['draftId'], _draftId);
      expect(sent['isDraft'], isTrue);
      expect(find.textContaining('Draft saved'), findsOneWidget);
      expectHealthy(tester, 'draft saved');
    });
  });

  group('Print', () {
    testWidgets('an order prints its invoice from the server', (tester) async {
      final h = await launch(tester, 'seller');
      await open(tester, h, '/orders/$_orderId');
      final invoiceId = fixtures['roles']['seller']['GET /commerce/orders/$_orderId']['body']['order']['invoiceDocumentId'];
      final tile = find.text('Print or share as PDF');
      await tester.scrollUntilVisible(tile, 200, scrollable: find.byType(Scrollable).first);
      await tester.tap(tile);
      await settle(tester);
      expect(h.server.calls.last.path, '/documents/documents/$invoiceId/pdf');
      expect(find.textContaining('Invoice ORD-'), findsOneWidget, reason: 'the PDF screen is open with the order number');
    });
  });

  group('Staff', () {
    testWidgets('shows what each person did, flags what needs a look, and changes access in one tap', (tester) async {
      final h = await launch(tester, 'owner');
      await open(tester, h, '/admin/staff');
      expect(find.text('Mobile seller'), findsOneWidget);
      expect(find.text('Needs a look'), findsOneWidget);
      await tester.tap(find.text('Activity'));
      await settle(tester);
      expect(find.textContaining('Made a sale at the counter'), findsWidgets);
      expect(find.byIcon(Icons.flag_rounded), findsWidgets);
      await tester.tap(find.byKey(const ValueKey('activity-filter-FLAGGED')));
      await settle(tester);
      expect(h.server.calls.lastWhere((c) => c.path == '/mobile/staff/activity').queryParameters['flagged'], '1');
      expectHealthy(tester, 'staff activity');

      final seller = _staffMember('Mobile seller');
      await open(tester, h, '/admin/staff/${seller['memberId']}');
      expect(find.text('What they can open'), findsOneWidget);
      h.server.overrides['PATCH /mobile/staff/${seller['memberId']}'] = {
        'status': 200,
        'body': {'ok': true, 'member': <String, dynamic>{}},
      };
      final forms = find.byKey(const ValueKey('access-smart_forms-WRITE'));
      await tester.ensureVisible(forms);
      await settle(tester, 2);
      await tester.tap(forms);
      await settle(tester, 6);
      await tester.tap(find.text("Can't open").last);
      await settle(tester);
      final patch = h.server.calls.lastWhere((c) => c.method == 'PATCH');
      expect(patch.data, {
        'modules': {'smart_forms': 'NONE'},
      });
      expect(find.text('Access changed'), findsOneWidget);
      expectHealthy(tester, 'staff member');
    });

    testWidgets('nobody can change their own access', (tester) async {
      final h = await launch(tester, 'owner');
      await open(tester, h, '/admin/staff/${_staffMember('Mobile owner')['memberId']}');
      expect(find.textContaining('You cannot change your own access'), findsOneWidget);
      expect(find.byKey(const Key('staff-suspend')), findsNothing);
      expectHealthy(tester, 'own staff page');
    });
  });

  group('Sell', () {
    Future<Harness> toPos(WidgetTester tester) async {
      final h = await launch(tester, 'seller');
      await open(tester, h, '/pos');
      expect(find.text('Iced Lemon Tea'), findsOneWidget);
      return h;
    }

    Future<void> addTea(WidgetTester tester) async {
      await tester.tap(find.text('Iced Lemon Tea'));
      await settle(tester);
      expect(find.text('Choose an option'), findsOneWidget);
      await tester.tap(find.text('Standard'));
      await settle(tester);
    }

    testWidgets('sells with cash: server price, one key, change shown', (tester) async {
      final h = await toPos(tester);
      await addTea(tester);
      expect(find.byKey(const Key('pos-charge')), findsOneWidget);
      await tester.tap(find.byKey(const Key('pos-charge')));
      await settle(tester);
      await tester.enterText(find.byKey(const Key('pos-received')), '5');
      await settle(tester, 3);
      expect(find.textContaining('Change'), findsWidgets);
      await tester.tap(find.byKey(const Key('pos-complete')));
      await settle(tester);

      final sent = h.server.calls.lastWhere((c) => c.path == '/commerce/pos/checkout');
      final body = sent.data as Map<String, dynamic>;
      expect(body['idempotencyKey'], startsWith('mob_pos_'));
      expect(body['payment'], {'method': 'CASH', 'tendered': 5.0, 'reference': null});
      expect(body['items'], [
        {'productId': fixtures['productId'], 'quantity': 1},
      ]);
      expect(body.containsKey('paymentMethod'), isFalse);
      expect(find.text('Sale complete'), findsOneWidget);
      expect(find.text('Change to give'), findsOneWidget);
      expectHealthy(tester, 'sale done');

      // Paid in full, so the button prints the receipt of this sale.
      final receiptId = fixtures['roles']['seller']['POST /commerce/pos/checkout']['body']['receiptDocumentId'];
      await tester.tap(find.byKey(const Key('pos-print')));
      await settle(tester);
      expect(h.server.calls.last.path, '/documents/documents/$receiptId/pdf');
      expect(h.server.calls.last.responseType, ResponseType.bytes);
      await tester.tap(find.byTooltip('Back'));
      await settle(tester);
      await tester.tap(find.text('New sale'));
      await settle(tester);
      expect(find.byKey(const Key('pos-charge')), findsNothing, reason: 'cart emptied after the sale');
    });

    testWidgets('shows the stock problem and keeps the cart', (tester) async {
      final h = await toPos(tester);
      h.server.overrides['POST /commerce/pos/checkout'] =
          Map<String, dynamic>.from(fixtures['roles']['seller']['POST /commerce/pos/checkout#409'] as Map);
      await addTea(tester);
      await tester.tap(find.byKey(const Key('pos-charge')));
      await settle(tester);
      await tester.tap(find.byKey(const Key('pos-complete')));
      await settle(tester);
      expect(find.textContaining('Not enough stock'), findsOneWidget);
      expect(find.byKey(const Key('pos-charge')), findsOneWidget);
      expect(find.text('Sale complete'), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('offers to save the sale on the phone when offline, with its key and company', (tester) async {
      final h = await toPos(tester);
      await addTea(tester);
      h.server.offline = true;
      await tester.tap(find.byKey(const Key('pos-charge')));
      await settle(tester);
      await tester.tap(find.byKey(const Key('pos-complete')));
      await settle(tester);
      expect(find.text('No connection'), findsOneWidget);
      await tester.tap(find.text('Save offline'));
      await settle(tester);
      final queued = await h.container.read(offlineQueueProvider).list();
      expect(queued, hasLength(1));
      expect(queued.first.payload['idempotencyKey'], startsWith('mob_pos_'));
      expect(queued.first.payload['companyId'], fixtures['companyId']);
      expect(find.byKey(const Key('pos-charge')), findsNothing);
      expect(tester.takeException(), isNull);
    });
  });
}
