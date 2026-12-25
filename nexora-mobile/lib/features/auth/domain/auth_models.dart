class UserModel {
  final String id;
  final String email;
  final String name;
  final String role;
  final bool isPlatformAdmin;

  const UserModel({
    required this.id,
    required this.email,
    required this.name,
    required this.role,
    required this.isPlatformAdmin,
  });

  factory UserModel.fromJson(Map<String, dynamic> json) => UserModel(
        id: json['id']?.toString() ?? '',
        email: json['email']?.toString() ?? '',
        name: json['name']?.toString() ?? '',
        role: json['role']?.toString() ?? 'USER',
        isPlatformAdmin: json['isPlatformAdmin'] == true || json['role'] == 'ADMIN',
      );
}

class CompanySummary {
  final String id;
  final String name;
  final String? currency;
  final String role;

  const CompanySummary({
    required this.id,
    required this.name,
    this.currency,
    required this.role,
  });

  factory CompanySummary.fromJson(Map<String, dynamic> json) => CompanySummary(
        id: json['id']?.toString() ?? '',
        name: json['name']?.toString() ?? 'Workspace',
        currency: json['currency']?.toString(),
        role: json['role']?.toString() ?? 'VIEWER',
      );
}

class EmployeeSummary {
  final String id;
  final String? employeeCode;
  final String fullName;
  final String? fullNameKm;
  final String? position;
  final String status;
  final double annualLeaveBalance;
  final double sickLeaveBalance;

  const EmployeeSummary({
    required this.id,
    this.employeeCode,
    required this.fullName,
    this.fullNameKm,
    this.position,
    required this.status,
    required this.annualLeaveBalance,
    required this.sickLeaveBalance,
  });

  factory EmployeeSummary.fromJson(Map<String, dynamic> json) => EmployeeSummary(
        id: json['id']?.toString() ?? '',
        employeeCode: json['employeeCode']?.toString(),
        fullName: json['fullName']?.toString() ?? '',
        fullNameKm: json['fullNameKm']?.toString(),
        position: json['position']?.toString(),
        status: json['status']?.toString() ?? 'ACTIVE',
        annualLeaveBalance: (json['annualLeaveBalance'] as num?)?.toDouble() ?? 0,
        sickLeaveBalance: (json['sickLeaveBalance'] as num?)?.toDouble() ?? 0,
      );
}

/// The workspaces the mobile app can show. A person may hold several (e.g. an owner who is also on payroll).
enum Persona {
  owner('OWNER'),
  sales('SALES'),
  accountant('ACCOUNTANT'),
  employee('EMPLOYEE');

  final String code;
  const Persona(this.code);

  static Persona? fromCode(String? code) {
    for (final p in Persona.values) {
      if (p.code == code) return p;
    }
    return null;
  }
}

class ModuleAccess {
  final bool canRead;
  final bool canWrite;

  /// Manager level (APPROVE): refunds, cancelling paid orders, payment settings; for 'stock', opening stock and count approval.
  final bool canApprove;
  const ModuleAccess({required this.canRead, required this.canWrite, this.canApprove = false});

  factory ModuleAccess.fromJson(Map<String, dynamic> json) =>
      ModuleAccess(canRead: json['canRead'] == true, canWrite: json['canWrite'] == true, canApprove: json['canApprove'] == true);
}

class EffectivePermissions {
  final String role;
  final String dashboardMode; // 'MANAGER' | 'EMPLOYEE'
  final String dataScope; // 'COMPANY' | 'ASSIGNED' | 'OWN'
  final List<String> enabledModules;
  final Map<String, bool> modules;
  final Map<String, bool> actions;
  final List<Persona> personas;
  final Persona? primaryPersona;

  /// Per feature module (sales_commerce, accounting_finance, ...): may this person read / change it.
  final Map<String, ModuleAccess> moduleAccess;

  const EffectivePermissions({
    required this.role,
    required this.dashboardMode,
    required this.dataScope,
    required this.enabledModules,
    required this.modules,
    required this.actions,
    this.personas = const [],
    this.primaryPersona,
    this.moduleAccess = const {},
  });

  bool get isManager => dashboardMode == 'MANAGER';
  bool canModule(String key) => modules[key] == true;
  bool canAction(String key) => actions[key] == true;
  bool canRead(String moduleCode) => moduleAccess[moduleCode]?.canRead == true;
  bool canWrite(String moduleCode) => moduleAccess[moduleCode]?.canWrite == true;
  bool canApprove(String moduleCode) => moduleAccess[moduleCode]?.canApprove == true;

  /// Products & stock (separate from selling): stock keepers add products and receive/remove/count/move stock.
  bool get canEditStock => canWrite('stock');

  /// Stock manager: opening stock and approving counts.
  bool get canApproveStock => canApprove('stock');
  bool has(Persona p) => personas.contains(p);

  factory EffectivePermissions.fromJson(Map<String, dynamic> json) {
    final rawMods = Map<String, dynamic>.from(json['modules'] as Map? ?? {});
    final rawActs = Map<String, dynamic>.from(json['actions'] as Map? ?? {});
    final rawAccess = Map<String, dynamic>.from(json['moduleAccess'] as Map? ?? {});
    final personas = (json['personas'] as List? ?? [])
        .map((e) => Persona.fromCode(e?.toString()))
        .whereType<Persona>()
        .toList();
    return EffectivePermissions(
      role: json['role']?.toString() ?? 'VIEWER',
      dashboardMode: json['dashboardMode']?.toString() ?? 'EMPLOYEE',
      dataScope: json['dataScope']?.toString() ?? 'OWN',
      enabledModules: List<String>.from(json['enabledModules'] as List? ?? []),
      modules: rawMods.map((k, v) => MapEntry(k, v == true)),
      actions: rawActs.map((k, v) => MapEntry(k, v == true)),
      personas: personas,
      primaryPersona: Persona.fromCode(json['primaryPersona']?.toString()),
      moduleAccess: rawAccess.map(
        (k, v) => MapEntry(k, ModuleAccess.fromJson(Map<String, dynamic>.from(v as Map? ?? {}))),
      ),
    );
  }
}

class MobileBootstrap {
  final UserModel user;
  final String? activeCompanyId;
  final List<CompanySummary> companies;
  final String subscriptionStatus;
  final String planName;
  final EmployeeSummary? employee;
  final EffectivePermissions permissions;

  const MobileBootstrap({
    required this.user,
    required this.activeCompanyId,
    required this.companies,
    required this.subscriptionStatus,
    required this.planName,
    required this.employee,
    required this.permissions,
  });

  CompanySummary? get activeCompany {
    if (companies.isEmpty) return null;
    for (final c in companies) {
      if (c.id == activeCompanyId) return c;
    }
    return companies.first;
  }

  factory MobileBootstrap.fromJson(Map<String, dynamic> json) {
    final sub = Map<String, dynamic>.from(json['subscription'] as Map? ?? {});
    final rawCompanies = (json['companies'] as List? ?? [])
        .map((e) => CompanySummary.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
    return MobileBootstrap(
      user: UserModel.fromJson(Map<String, dynamic>.from(json['user'] as Map)),
      activeCompanyId: json['activeCompanyId']?.toString(),
      companies: rawCompanies,
      subscriptionStatus: sub['status']?.toString() ?? 'ACTIVE',
      planName: sub['planName']?.toString() ?? 'Standard',
      employee: json['employee'] != null
          ? EmployeeSummary.fromJson(Map<String, dynamic>.from(json['employee'] as Map))
          : null,
      permissions: EffectivePermissions.fromJson(
        Map<String, dynamic>.from(json['permissions'] as Map? ?? {}),
      ),
    );
  }
}
