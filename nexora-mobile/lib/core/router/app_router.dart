import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../features/admin/presentation/admin_screens.dart';
import '../../features/ai_sales/ai_sales_screen.dart';
import '../../features/admin/presentation/staff_screens.dart';
import '../../features/assistant/presentation/assistant_screen.dart';
import '../../features/auth/domain/auth_models.dart';
import '../../features/auth/presentation/auth_provider.dart';
import '../../features/auth/presentation/login_screen.dart';
import '../../features/banking/presentation/banking_screen.dart';
import '../../features/crm/presentation/customer_center_screen.dart';
import '../../features/dashboard/presentation/home_screen.dart';
import '../../features/finance/presentation/finance_screens.dart';
import '../../features/finance/presentation/money_screens.dart';
import '../../features/finance/presentation/procurement_screen.dart';
import '../../features/forms/presentation/forms_screens.dart';
import '../../features/hr/presentation/attendance_station_screens.dart';
import '../../features/hr/presentation/hr_screens.dart';
import '../../features/hr/presentation/claims_screens.dart';
import '../../features/hr/presentation/payroll_screens.dart';
import '../../features/hr/presentation/team_hr_screens.dart';
import '../../features/stock/stock_ops_screens.dart';
import '../../features/inbox/presentation/conversation_screen.dart';
import '../../features/inbox/presentation/inbox_screen.dart';
import '../../features/orders/presentation/deliveries_screen.dart';
import '../../features/orders/presentation/order_detail_screen.dart';
import '../../features/orders/presentation/orders_screen.dart';
import '../../features/pos/presentation/pos_screen.dart';
import '../../features/products/presentation/products_screen.dart';
import '../../features/products/presentation/stock_list_screen.dart';
import '../../features/profile/presentation/profile_screen.dart';
import '../../features/shell/presentation/role_shell.dart';
import '../../features/quotations/quotations_screens.dart';
import '../../features/tables/presentation/tables_screens.dart';
import '../../features/tasks/presentation/tasks_screen.dart';

final _rootKey = GlobalKey<NavigatorState>();
final _shellKey = GlobalKey<NavigatorState>();

/// Whether this person may open a screen. Mirrors the server's rules, so the app never shows a screen the API refuses.
bool canOpen(String path, EffectivePermissions p) {
  if (path.startsWith('/inbox') || path.startsWith('/orders') || path.startsWith('/deliveries') || path.startsWith('/customers')) return p.canRead('sales_commerce');
  if (path == '/pos' || path == '/sell') return p.canWrite('sales_commerce');
  if (path == '/stock/receive' || path == '/stock/remove' || path.startsWith('/stock/count')) return p.canEditStock;
  if (path.startsWith('/hr/')) return (p.isManager && p.canRead('payroll_hr')) || p.canWrite('payroll_hr');
  if (path.startsWith('/products') || path.startsWith('/stock') || path.startsWith('/tables') || path.startsWith('/quotations') || path == '/ai-sales') return p.canRead('sales_commerce');
  if (path.startsWith('/attendance')) return p.isManager;
  if (path.startsWith('/finance') || path.startsWith('/money') || path.startsWith('/procurement') || path.startsWith('/banking')) return p.canRead('accounting_finance');
  if (path.startsWith('/payroll')) return p.canRead('payroll_hr');
  if (path == '/claims') return p.has(Persona.employee);
  if (path.startsWith('/team/')) return p.isManager || p.has(Persona.employee);
  if (path.startsWith('/me/') || path.startsWith('/my-portal')) return p.has(Persona.employee);
  if (path == '/approvals') return p.isManager || p.has(Persona.employee);
  if (path == '/reports' || path.startsWith('/admin')) return p.isManager;
  if (path.startsWith('/forms')) return p.canModule('forms');
  return true;
}

/// Re-runs the redirect when sign-in state or the active workspace changes, without rebuilding the router
/// (so switching workspace or refreshing permissions keeps the navigation stack).
class _RouterRefresh extends ChangeNotifier {
  _RouterRefresh(Ref ref) {
    ref.listen(authProvider.select((a) => (a.status, a.bootstrap)), (_, _) => notifyListeners());
    ref.listen(activePersonaProvider, (_, _) => notifyListeners());
  }
}

final appRouterProvider = Provider<GoRouter>((ref) {
  final refresh = _RouterRefresh(ref);
  ref.onDispose(refresh.dispose);

  return GoRouter(
    navigatorKey: _rootKey,
    initialLocation: '/home',
    refreshListenable: refresh,
    redirect: (context, state) {
      final auth = ref.read(authProvider);
      final loc = state.matchedLocation;
      const publicPages = ['/login', '/splash', '/offline'];

      if (auth.bootstrap == null) {
        switch (auth.status) {
          case AuthStatus.initial:
          case AuthStatus.loading:
            return loc == '/login' || loc == '/splash' ? null : '/splash';
          case AuthStatus.offline:
            return loc == '/offline' ? null : '/offline';
          case AuthStatus.unauthenticated:
          case AuthStatus.authenticated:
            return loc == '/login' ? null : '/login';
        }
      }
      if (auth.status == AuthStatus.unauthenticated) return loc == '/login' ? null : '/login';

      final perms = auth.bootstrap!.permissions;
      if (ref.read(activePersonaProvider) == null) return loc == '/no-access' ? null : '/no-access';
      if (publicPages.contains(loc) || loc == '/no-access') return '/home';
      if (!canOpen(loc, perms)) return '/home';
      return null;
    },
    routes: [
      GoRoute(path: '/login', builder: (_, _) => const LoginScreen()),
      GoRoute(path: '/splash', builder: (_, _) => const SplashScreen()),
      GoRoute(path: '/offline', builder: (_, _) => const OfflineScreen()),
      GoRoute(path: '/no-access', builder: (_, _) => const NoAccessScreen()),
      ShellRoute(
        navigatorKey: _shellKey,
        builder: (context, state, child) => RoleShell(child: child),
        routes: [
          GoRoute(path: '/home', builder: (_, _) => const HomeScreen()),
          GoRoute(path: '/inbox', builder: (_, _) => const InboxScreen()),
          GoRoute(path: '/orders', builder: (_, _) => const OrdersScreen()),
          GoRoute(path: '/approvals', builder: (_, _) => const TeamApprovalsScreen()),
          GoRoute(path: '/pos', builder: (_, _) => const PosScreen()),
          GoRoute(path: '/finance', builder: (_, _) => const FinanceHomeScreen()),
          GoRoute(
            path: '/finance/receivables',
            builder: (_, state) => ReceivablesScreen(payables: state.uri.queryParameters['tab'] == 'ap'),
          ),
          GoRoute(path: '/finance/payments', builder: (_, _) => const PaymentsReceivedScreen()),
          GoRoute(path: '/finance/close', builder: (_, _) => const MonthEndScreen()),
          GoRoute(path: '/me/attendance', builder: (_, _) => const AttendanceHistoryScreen()),
          GoRoute(path: '/me/leave', builder: (_, _) => const LeaveScreen()),
          GoRoute(path: '/me/payslips', builder: (_, _) => const PayslipsScreen()),
          GoRoute(path: '/more', builder: (_, _) => const ProfileScreen()),
        ],
      ),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/inbox/:id',
        builder: (_, state) => ConversationScreen(id: state.pathParameters['id']!),
      ),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/deliveries',
        builder: (_, _) => const DeliveriesScreen(),
      ),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/customers',
        builder: (_, _) => const CustomerCenterScreen(),
      ),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/orders/:id',
        builder: (_, state) => OrderDetailScreen(id: state.pathParameters['id']!),
      ),
      // The employee portal opened from an owner's or manager's menu sits above the tabs, so its links open
      // full screens here too (pushing a tab route from it would land in the hidden tabs underneath).
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/my-portal',
        builder: (_, _) => const EssHomeScreen(),
        routes: [
          GoRoute(parentNavigatorKey: _rootKey, path: 'attendance', builder: (_, _) => const AttendanceHistoryScreen()),
          GoRoute(parentNavigatorKey: _rootKey, path: 'leave', builder: (_, _) => const LeaveScreen()),
          GoRoute(parentNavigatorKey: _rootKey, path: 'payslips', builder: (_, _) => const PayslipsScreen()),
          GoRoute(parentNavigatorKey: _rootKey, path: 'approvals', builder: (_, _) => const TeamApprovalsScreen()),
        ],
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/sell', builder: (_, _) => const PosScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/products', builder: (_, _) => const ProductsScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/stock', builder: (_, _) => const StockListScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/stock/work', builder: (_, _) => const StockOpsScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/stock/receive',
        builder: (_, st) => ReceiveStockScreen(productId: st.uri.queryParameters['productId']),
      ),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/stock/remove',
        builder: (_, st) => RemoveStockScreen(productId: st.uri.queryParameters['productId']),
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/stock/count/:id', builder: (_, st) => StockCountScreen(id: st.pathParameters['id']!)),
      GoRoute(parentNavigatorKey: _rootKey, path: '/hr/employees', builder: (_, _) => const EmployeesScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/hr/employees/:id', builder: (_, st) => EmployeeDetailScreen(id: st.pathParameters['id']!)),
      GoRoute(parentNavigatorKey: _rootKey, path: '/hr/attendance', builder: (_, _) => const AttendanceBoardScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/products/:id',
        builder: (_, state) => ProductDetailScreen(id: state.pathParameters['id']!),
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/assistant', builder: (_, _) => const AssistantScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/tasks', builder: (_, _) => const TasksScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/reports', builder: (_, _) => const ExecutiveReportsScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/admin/staff', builder: (_, _) => const StaffScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/quotations', builder: (_, _) => const QuotationsScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/ai-sales', builder: (_, _) => const AiSalesScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/money/bills',
        builder: (_, st) => BillsScreen(initialView: st.uri.queryParameters['view'] ?? 'UNPAID'),
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/money/expense', builder: (_, _) => const NewExpenseScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/procurement', builder: (_, _) => const ProcurementScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/banking',
        builder: (_, st) => BankingScreen(initialTab: int.tryParse(st.uri.queryParameters['tab'] ?? '0') ?? 0),
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/payroll', builder: (_, _) => const PayrollRunsScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/payroll/:id', builder: (_, st) => PayrollRunScreen(id: st.pathParameters['id']!)),
      GoRoute(parentNavigatorKey: _rootKey, path: '/claims', builder: (_, _) => const MyClaimsScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/team/claims', builder: (_, _) => const TeamClaimsScreen()),
      GoRoute(parentNavigatorKey: _rootKey, path: '/team/leave', builder: (_, _) => const LeaveCalendarScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/quotations/:id',
        builder: (_, state) => QuotationDetailScreen(id: state.pathParameters['id']!),
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/tables', builder: (_, _) => const TablesScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/tables/:id',
        builder: (_, state) => TableBillScreen(id: state.pathParameters['id']!),
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/attendance/stations', builder: (_, _) => const AttendanceStationsScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/attendance/stations/:id',
        builder: (_, state) => AttendanceStationDisplayScreen(id: state.pathParameters['id']!),
      ),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/admin/staff/:id',
        builder: (_, state) => StaffMemberScreen(memberId: state.pathParameters['id']!),
      ),
      GoRoute(parentNavigatorKey: _rootKey, path: '/forms', builder: (_, _) => const FormsScreen()),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/forms/submissions/:id',
        builder: (_, state) => FormSubmissionScreen(id: state.pathParameters['id']!),
      ),
      GoRoute(
        parentNavigatorKey: _rootKey,
        path: '/forms/:id',
        builder: (_, state) => FormFillScreen(
          key: ValueKey('${state.pathParameters['id']}-${state.uri.queryParameters['draft']}'),
          formId: state.pathParameters['id']!,
          draftId: state.uri.queryParameters['draft'],
        ),
      ),
    ],
  );
});
