import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_business/core/config/app_config.dart';
import 'package:nexora_business/core/l10n/app_strings.dart';
import 'package:nexora_business/core/storage/secure_storage.dart';
import 'package:nexora_business/features/auth/domain/auth_models.dart';
import 'package:nexora_business/core/router/app_router.dart';
import 'package:nexora_business/core/widgets/ui.dart';
import 'package:nexora_business/features/auth/presentation/login_screen.dart';
import 'package:nexora_business/features/orders/presentation/orders_screen.dart';
import 'package:nexora_business/features/shell/presentation/role_shell.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  group('RBAC & Subscription Permission Gating', () {
    test('Manager bootstrap enables manager mode and approval actions', () {
      final boot = MobileBootstrap.fromJson({
        'user': {
          'id': 'u1',
          'email': 'owner@nexora.kh',
          'name': 'Owner',
          'role': 'USER',
          'isPlatformAdmin': false,
        },
        'activeCompanyId': 'c1',
        'companies': [
          {'id': 'c1', 'name': 'Nexora Mart', 'currency': 'USD', 'role': 'OWNER'},
        ],
        'subscription': {'status': 'ACTIVE', 'planName': 'Business Pro'},
        'permissions': {
          'role': 'OWNER',
          'dashboardMode': 'MANAGER',
          'dataScope': 'COMPANY',
          'enabledModules': ['COMMERCE', 'HR', 'CRM', 'ACCOUNTING'],
          'modules': {
            'salesPos': true,
            'accounting': true,
            'crmInbox': true,
            'hrAttendance': true,
          },
          'actions': {
            'approveLeave': true,
            'viewFinance': true,
          },
        },
      });

      expect(boot.permissions.isManager, isTrue);
      expect(boot.permissions.canModule('salesPos'), isTrue);
      expect(boot.permissions.canAction('approveLeave'), isTrue);
      expect(boot.activeCompany?.name, 'Nexora Mart');
    });

    test('Employee bootstrap restricts finance and approvals', () {
      final perms = EffectivePermissions.fromJson({
        'role': 'MEMBER',
        'dashboardMode': 'EMPLOYEE',
        'dataScope': 'OWN',
        'enabledModules': ['HR'],
        'modules': {
          'hrAttendance': true,
          'accounting': false,
        },
        'actions': {
          'approveLeave': false,
          'viewFinance': false,
        },
      });

      expect(perms.isManager, isFalse);
      expect(perms.canModule('hrAttendance'), isTrue);
      expect(perms.canModule('accounting'), isFalse);
      expect(perms.canAction('approveLeave'), isFalse);
    });
  });

  group('Khmer & English Localization', () {
    test('Returns Khmer strings when isKm is true', () {
      const en = AppStrings(false);
      const km = AppStrings(true);
      expect(en.navHome, 'Home');
      expect(km.navHome, 'ទំព័រដើម');
      expect(km.checkIn, 'ចុះវត្តមានចូល');
    });
  });

  group('Offline Draft Queue', () {
    test('Enqueues and removes idempotent offline drafts', () async {
      SharedPreferences.setMockInitialValues({});
      final queue = OfflineDraftQueue();
      final item = await queue.enqueue(
        type: 'DRAFT_ORDER',
        title: 'Offline Order #1',
        payload: {'total': 25.0},
      );
      expect(item.idempotencyKey.startsWith('mob_'), isTrue);

      final listed = await queue.list();
      expect(listed.length, 1);
      expect(listed.first.title, 'Offline Order #1');

      await queue.remove(item.id);
      expect(await queue.list(), isEmpty);
    });
  });

  group('Wi-Fi IP & API URL Normalization', () {
    test('Normalizes shorthand Wi-Fi IP to http://<ip>:4000/api/v1', () {
      expect(
        AppConfig.normalizeApiBaseUrl('192.168.1.4'),
        'http://192.168.1.4:4000/api/v1',
      );
      expect(
        AppConfig.normalizeApiBaseUrl('192.168.1.4:4000'),
        'http://192.168.1.4:4000/api/v1',
      );
      expect(
        AppConfig.normalizeApiBaseUrl('https://api.nexora.kh/api/v1/'),
        'https://api.nexora.kh/api/v1',
      );
    });
  });

  group('Workspaces by role', () {
    EffectivePermissions perms(List<String> personas, Map<String, Map<String, bool>> access, {String mode = 'EMPLOYEE', String? primary}) =>
        EffectivePermissions.fromJson({
          'role': mode == 'MANAGER' ? 'OWNER' : 'MEMBER',
          'dashboardMode': mode,
          'personas': personas,
          'primaryPersona': primary ?? (personas.isEmpty ? null : personas.first),
          'moduleAccess': access,
          'modules': {'forms': false},
        });

    final owner = perms(['OWNER', 'SALES', 'ACCOUNTANT', 'EMPLOYEE'], {
      'sales_commerce': {'canRead': true, 'canWrite': true},
      'accounting_finance': {'canRead': true, 'canWrite': true},
    }, mode: 'MANAGER');
    final seller = perms(['SALES'], {'sales_commerce': {'canRead': true, 'canWrite': true}});
    final readOnlySeller = perms(['SALES'], {'sales_commerce': {'canRead': true, 'canWrite': false}});
    final accountant = perms(['ACCOUNTANT'], {'accounting_finance': {'canRead': true, 'canWrite': false}});
    final employee = perms(['EMPLOYEE'], {});

    test('reads roles and module access from bootstrap', () {
      expect(owner.personas, [Persona.owner, Persona.sales, Persona.accountant, Persona.employee]);
      expect(owner.primaryPersona, Persona.owner);
      expect(seller.canWrite('sales_commerce'), isTrue);
      expect(accountant.canRead('accounting_finance'), isTrue);
      expect(accountant.canWrite('accounting_finance'), isFalse);
      expect(employee.canRead('sales_commerce'), isFalse);
      // An older server without personas still parses.
      expect(EffectivePermissions.fromJson({'role': 'MEMBER'}).personas, isEmpty);
    });

    test('opens only the screens each role may use', () {
      for (final path in ['/inbox', '/orders', '/orders/1', '/pos', '/finance/receivables', '/me/leave', '/reports', '/approvals']) {
        expect(canOpen(path, owner), isTrue, reason: path);
      }
      expect(canOpen('/inbox/abc', seller), isTrue);
      expect(canOpen('/pos', seller), isTrue);
      expect(canOpen('/pos', readOnlySeller), isFalse);
      expect(canOpen('/finance', seller), isFalse);
      expect(canOpen('/me/payslips', seller), isFalse);

      expect(canOpen('/finance/close', accountant), isTrue);
      expect(canOpen('/orders', accountant), isFalse);
      expect(canOpen('/reports', accountant), isFalse);

      expect(canOpen('/me/attendance', employee), isTrue);
      expect(canOpen('/inbox', employee), isFalse);
      expect(canOpen('/finance', employee), isFalse);
      expect(canOpen('/admin/staff', employee), isFalse);
    });

    test('gives each role its own bottom menu', () {
      const s = AppStrings(false);
      List<String> paths(Persona p, EffectivePermissions e) => tabsFor(p, e, s).map((t) => t.path).toList();
      expect(paths(Persona.owner, owner), ['/home', '/inbox', '/orders', '/approvals', '/more']);
      expect(paths(Persona.sales, seller), ['/home', '/inbox', '/orders', '/pos', '/more']);
      expect(paths(Persona.sales, readOnlySeller), ['/home', '/inbox', '/orders', '/more']);
      expect(paths(Persona.accountant, accountant), ['/home', '/finance/receivables', '/finance/payments', '/finance/close', '/more']);
      expect(paths(Persona.employee, employee), ['/home', '/me/attendance', '/me/leave', '/me/payslips', '/more']);
      expect(tabsFor(Persona.employee, employee, const AppStrings(true)).map((t) => t.label), contains('ច្បាប់'));
    });
  });

  group('Formatting and safe JSON reads', () {
    test('reads odd API values without crashing', () {
      final m = <String, dynamic>{'a': '12.5', 'b': 3, 'c': null, 'd': '2026-12-11T03:00:00.000Z', 'l': [{'x': 1}, 'bad'], 'o': {'k': 'v'}};
      expect(m.dbl('a'), 12.5);
      expect(m.integer('b'), 3);
      expect(m.str('c', 'none'), 'none');
      expect(m.strOrNull('c'), isNull);
      expect(m.date('d')?.toUtc().hour, 3);
      expect(m.list('l'), hasLength(1));
      expect(m.obj('o').str('k'), 'v');
      expect(m.obj('missing'), isEmpty);
    });

    test('formats money and codes', () {
      expect(fmtMoney(1234.5), r'$1,234.50');
      expect(fmtMoney(12000, 'KHR'), '៛12,000');
      expect(humanize('NOT_RECEIVED'), 'Not received');
      expect(statusColor('PAID'), isNot(statusColor('UNPAID')));
    });
  });

  group('Order card', () {
    testWidgets('shows number, customer, total and what is still owed', (tester) async {
      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            home: Scaffold(
              body: OrderCard(
                order: const {
                  'id': 'o1',
                  'orderNumber': 'SO-0042',
                  'customerName': 'Srey Pov',
                  'grandTotal': 30,
                  'paidAmount': 10,
                  'currency': 'USD',
                  'status': 'CONFIRMED',
                  'paymentStatus': 'PARTIAL',
                  'orderDate': '2026-12-11T03:00:00.000Z',
                  'items': [
                    {'productName': 'Phone Case', 'quantity': 3},
                  ],
                },
                onTap: () {},
              ),
            ),
          ),
        ),
      );
      expect(find.text('SO-0042'), findsOneWidget);
      expect(find.text(r'$30.00'), findsOneWidget);
      expect(find.text('3× Phone Case'), findsOneWidget);
      expect(find.text(r'Owes $20.00'), findsOneWidget);
      expect(find.text('Partial'), findsOneWidget);
    });
  });

  group('LoginScreen Widget Test', () {
    testWidgets('Renders Nexora Business login form and EN/ខ្មែរ toggle', (tester) async {
      await tester.pumpWidget(
        const ProviderScope(
          child: MaterialApp(home: LoginScreen()),
        ),
      );
      await tester.pump();

      expect(find.text('Nexora Business'), findsOneWidget);
      expect(find.text('Sign In'), findsOneWidget);
      expect(find.text('ខ្មែរ'), findsOneWidget);
    });
  });
}
