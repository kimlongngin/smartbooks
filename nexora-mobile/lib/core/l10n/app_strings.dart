import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../features/auth/domain/auth_models.dart';

final localeProvider = StateProvider<Locale>((ref) => const Locale('en'));

class AppStrings {
  final bool isKm;
  const AppStrings(this.isKm);

  static AppStrings of(WidgetRef ref) {
    return AppStrings(ref.watch(localeProvider).languageCode == 'km');
  }

  String t(String en, String km) => isKm ? km : en;

  // Navigation
  String get navHome => t('Home', 'ទំព័រដើម');
  String get navTasks => t('Tasks', 'ការងារ');
  String get navInbox => t('Inbox', 'ប្រអប់សារ');
  String get navProfile => t('Profile', 'គណនី');
  String get navOrders => t('Orders', 'ការបញ្ជាទិញ');
  String get navApprovals => t('Approvals', 'អនុម័ត');
  String get navMore => t('More', 'ផ្សេងៗ');
  String get navPos => t('POS Sale', 'លក់ POS');
  String get navReceivables => t('Owed', 'ប្រាក់ជំពាក់');
  String get navPayments => t('Payments', 'ការទូទាត់');
  String get navMonthEnd => t('Month-end', 'បិទខែ');
  String get navAttendance => t('Attendance', 'វត្តមាន');
  String get navLeave => t('Leave', 'ច្បាប់');
  String get navPayslips => t('Payslips', 'ប្រាក់ខែ');

  // Workspaces (roles)
  String personaName(Persona p) => switch (p) {
        Persona.owner => t('Owner', 'ម្ចាស់អាជីវកម្ម'),
        Persona.sales => t('Sales', 'ការលក់'),
        Persona.accountant => t('Accounting', 'គណនេយ្យ'),
        Persona.employee => t('My work', 'ការងាររបស់ខ្ញុំ'),
      };
  String personaHint(Persona p) => switch (p) {
        Persona.owner => t('The whole business: sales, team, money', 'អាជីវកម្មទាំងមូល៖ ការលក់ ក្រុមការងារ ហិរញ្ញវត្ថុ'),
        Persona.sales => t('Your customers, chats and orders', 'អតិថិជន សារ និងការបញ្ជាទិញរបស់អ្នក'),
        Persona.accountant => t('Receivables, payments and month-end', 'ប្រាក់ជំពាក់ ការទូទាត់ និងការបិទខែ'),
        Persona.employee => t('Attendance, leave and payslips', 'វត្តមាន ច្បាប់ និងប្រាក់ខែ'),
      };
  String get switchWorkspace => t('Switch workspace', 'ប្តូរផ្ទាំងការងារ');

  // Auth
  String get appTitle => 'AutoBooks';
  String get loginSubtitle => t(
        'Manage operations, sales, HR & AI in one workspace',
        'គ្រប់គ្រងអាជីវកម្ម ការលក់ បុគ្គលិក និង AI ក្នុងកម្មវិធីតែមួយ',
      );
  String get emailLabel => t('Email address', 'អ៊ីមែល');
  String get passwordLabel => t('Password', 'ពាក្យសម្ងាត់');
  String get signIn => t('Sign In', 'ចូលប្រើប្រាស់');
  String get serverUrl => t('Server API URL', 'អាសយដ្ឋាន API');
  String get biometricUnlock => t('Unlock with Biometrics', 'ដោះសោដោយស្កេនម្រាមដៃ/មុខ');
  String get logout => t('Sign Out', 'ចាកចេញ');

  // Dashboard
  String get managerDashboard => t('Manager Overview', 'ទិដ្ឋភាពអ្នកគ្រប់គ្រង');
  String get employeeDashboard => t('My Workspace', 'កន្លែងធ្វើការរបស់ខ្ញុំ');
  String get todayRevenue => t('Today Revenue', 'ចំណូលថ្ងៃនេះ');
  String get totalRevenue => t('Total Revenue', 'ចំណូលសរុប');
  String get salesOrders => t('Sales Orders', 'ការបញ្ជាទិញ');
  String get unpaidInvoices => t('Unpaid Balance', 'វិក្កយបត្រមិនទាន់បង់');
  String get lowStock => t('Low Stock', 'ស្តុកទាប');
  String get openChats => t('Open Chats', 'សារកំពុងឆ្លើយ');
  String get pendingApprovals => t('Approvals', 'រង់ចាំអនុម័ត');
  String get crmLeads => t('Leads', 'អតិថិជនសក្តានុពល');
  String get quickModules => t('Business Modules', 'មុខងារអាជីវកម្ម');

  // Modules
  String get modPos => t('Sales & POS', 'លក់ និង POS');
  String get modInventory => t('Inventory', 'ស្តុកទំនិញ');
  String get modAttendance => t('HR & Attendance', 'វត្តមាន និង HR');
  String get modAccounting => t('Finance', 'គណនេយ្យ');
  String get modForms => t('Dynamic Forms', 'ទម្រង់បែបបទ');
  String get modAi => t('AI Assistant', 'ជំនួយការ AI');
  String get modReports => t('Reports', 'របាយការណ៍');
  String get modStaffControl => t('Staff & Roles', 'បុគ្គលិក និងសិទ្ធិ');
  String get modWorkflows => t('Workflows', 'លំហូរការងារ');
  String get adminControlCenter => t('Admin Control Center', 'មជ្ឈមណ្ឌលគ្រប់គ្រង Admin');
  String get newTask => t('Assign Task', 'បង្កើតការងារ');

  // Attendance
  String get checkIn => t('Check In', 'ចុះវត្តមានចូល');
  String get checkOut => t('Check Out', 'ចុះវត្តមានចេញ');
  String get annualLeave => t('Annual Leave', 'ច្បាប់ឈប់ប្រចាំឆ្នាំ');
  String get sickLeave => t('Sick Leave', 'ច្បាប់ឈប់ឈឺ');
  String get requestLeave => t('Request Leave', 'ស្នើសុំច្បាប់ឈប់');

  // POS
  String get searchProducts => t('Search products or SKU...', 'ស្វែងរកផលិតផល ឬ SKU...');
  String get cart => t('Cart', 'កន្ត្រក');
  String get checkout => t('Checkout', 'ទូទាត់ប្រាក់');
  String get saveOfflineDraft => t('Save Offline Draft', 'រក្សាទុកព្រាងក្រៅបណ្ដាញ');

  // Tasks & Approvals
  String get tasksAndApprovals => t('Tasks & Approvals', 'ការងារ និងការអនុម័ត');
  String get approve => t('Approve', 'អនុម័ត');
  String get reject => t('Reject', 'បដិសេធ');
  String get noTasks => t('All caught up! No pending tasks.', 'គ្មានការងាររង់ចាំទេ។');

  // Inbox
  String get salesInbox => t('Unified Sales Inbox', 'ប្រអប់សារលក់រួម');
  String get aiTakeover => t('Human Takeover', 'គ្រប់គ្រងដោយមនុស្ស');
  String get aiAuto => t('AI Auto', 'AI ឆ្លើយស្វ័យប្រវត្តិ');
  String get noConversations => t('No active customer conversations.', 'មិនទាន់មានសន្ទនាអតិថិជនទេ។');

  // Profile
  String get switchCompany => t('Switch Company', 'ប្តូរក្រុមហ៊ុន');
  String get language => t('Language', 'ភាសា');
  String get darkMode => t('Dark Mode', 'ផ្ទៃងងឹត');
  String get offlineQueue => t('Offline Sync Queue', 'ជួរធ្វើសមកាលកម្មក្រៅបណ្ដាញ');
  String get syncNow => t('Sync Now', 'ធ្វើសមកាលកម្មឥឡូវ');
  String get subscription => t('Subscription Plan', 'កញ្ចប់ជាវ');
}
