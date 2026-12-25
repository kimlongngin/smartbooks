import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/nexora_widgets.dart';
import '../../auth/presentation/auth_provider.dart';

final tasksDataProvider = FutureProvider<Map<String, dynamic>>((ref) async {
  return ref.watch(apiClientProvider).getJson('/mobile/tasks');
});

class TasksScreen extends ConsumerStatefulWidget {
  const TasksScreen({super.key});

  @override
  ConsumerState<TasksScreen> createState() => _TasksScreenState();
}

class _TasksScreenState extends ConsumerState<TasksScreen> {
  String _filter = 'ALL'; // ALL | OPEN | DONE

  Future<void> _decideLeave(String id, String action) async {
    try {
      await ref.read(apiClientProvider).postJson(
        '/mobile/approvals/leave/$id',
        data: {'action': action},
      );
      ref.invalidate(tasksDataProvider);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Leave request ${action}d')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _toggleTask(String id, String currentStatus) async {
    final nextStatus = currentStatus == 'DONE' ? 'OPEN' : 'DONE';
    try {
      await ref.read(apiClientProvider).patchJson(
        '/mobile/tasks/$id',
        data: {'status': nextStatus},
      );
      ref.invalidate(tasksDataProvider);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _showCreateTaskDialog(
    List<Map<String, dynamic>> staffOptions,
    bool isManager,
  ) async {
    final titleCtrl = TextEditingController();
    String? selectedOwnerId = staffOptions.isNotEmpty ? staffOptions.first['userId']?.toString() : null;

    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
          title: Text(isManager ? 'Assign Workflow Task' : 'New Personal Task'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: titleCtrl,
                decoration: const InputDecoration(labelText: 'Task title'),
                autofocus: true,
              ),
              if (isManager && staffOptions.isNotEmpty) ...[
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: selectedOwnerId,
                  decoration: const InputDecoration(labelText: 'Assign to Staff'),
                  items: [
                    for (final s in staffOptions)
                      DropdownMenuItem(
                        value: s['userId']?.toString(),
                        child: Text('${s['name']} (${s['role']})'),
                      ),
                  ],
                  onChanged: (v) => setDialogState(() => selectedOwnerId = v),
                ),
              ],
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(96, 44)),
              onPressed: () async {
                final title = titleCtrl.text.trim();
                if (title.isEmpty) return;
                Navigator.pop(ctx);
                try {
                  await ref.read(apiClientProvider).postJson(
                    '/mobile/tasks',
                    data: {
                      'title': title,
                      if (isManager && selectedOwnerId != null) 'ownerId': selectedOwnerId,
                    },
                  );
                  ref.invalidate(tasksDataProvider);
                } catch (e) {
                  if (mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
                  }
                }
              },
              child: const Text('Create'),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final tasksAsync = ref.watch(tasksDataProvider);
    final perms = ref.watch(authProvider).bootstrap?.permissions;
    final isManager = perms?.isManager ?? false;

    return Scaffold(
      appBar: AppBar(title: Text(s.tasksAndApprovals, style: const TextStyle(fontWeight: FontWeight.w800))),
      floatingActionButton: tasksAsync.maybeWhen(
        data: (data) {
          final staffOptions = List<Map<String, dynamic>>.from(
            (data['staffOptions'] as List? ?? []).map((e) => Map<String, dynamic>.from(e as Map)),
          );
          return FloatingActionButton.extended(
            onPressed: () => _showCreateTaskDialog(staffOptions, isManager),
            backgroundColor: NexoraColors.primaryBlue,
            foregroundColor: Colors.white,
            icon: const Icon(Icons.add_task_rounded),
            label: Text(s.newTask, style: const TextStyle(fontWeight: FontWeight.w700)),
          );
        },
        orElse: () => null,
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(tasksDataProvider),
        child: tasksAsync.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (e, _) => Center(child: Text(e.toString())),
          data: (data) {
            final approvals = List<Map<String, dynamic>>.from(
              (data['approvals'] as List? ?? []).map((e) => Map<String, dynamic>.from(e as Map)),
            );
            final allTasks = List<Map<String, dynamic>>.from(
              (data['tasks'] as List? ?? []).map((e) => Map<String, dynamic>.from(e as Map)),
            );
            final doneCount = allTasks.where((t) => t['status'] == 'DONE').length;
            final progress = allTasks.isEmpty ? 0.0 : doneCount / allTasks.length;

            final tasks = allTasks.where((t) {
              if (_filter == 'OPEN') return t['status'] != 'DONE';
              if (_filter == 'DONE') return t['status'] == 'DONE';
              return true;
            }).toList();

            if (approvals.isEmpty && allTasks.isEmpty) {
              return ListView(
                children: [
                  NexoraEmptyState(
                    icon: Icons.task_alt_rounded,
                    title: s.noTasks,
                    subtitle: s.t('Tap Assign Task below to start a new workflow.', 'ចុចប៊ូតុងខាងក្រោមដើម្បីបង្កើតការងារថ្មី។'),
                    color: NexoraColors.success,
                  ),
                ],
              );
            }

            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
              children: [
                if (allTasks.isNotEmpty) ...[
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                s.t('Workflow Progress', 'វឌ្ឍនភាពការងារ'),
                                style: const TextStyle(fontWeight: FontWeight.w700),
                              ),
                              Text(
                                '$doneCount / ${allTasks.length} Done',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w700,
                                  color: NexoraColors.primaryBlue,
                                  fontSize: 13,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 10),
                          ClipRRect(
                            borderRadius: BorderRadius.circular(8),
                            child: LinearProgressIndicator(
                              value: progress,
                              minHeight: 8,
                              backgroundColor: NexoraColors.borderLight,
                              color: NexoraColors.success,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 14),
                ],
                if (approvals.isNotEmpty) ...[
                  NexoraSectionHeader(title: '${s.pendingApprovals} (${approvals.length})'),
                  const SizedBox(height: 10),
                  for (final a in approvals)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Card(
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Container(
                                    padding: const EdgeInsets.all(8),
                                    decoration: BoxDecoration(
                                      color: NexoraColors.accentPurple.withValues(alpha: 0.12),
                                      borderRadius: BorderRadius.circular(10),
                                    ),
                                    child: const Icon(Icons.event_note_rounded, color: NexoraColors.accentPurple, size: 18),
                                  ),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          a['title']?.toString() ?? 'Approval Request',
                                          style: const TextStyle(fontWeight: FontWeight.w700),
                                        ),
                                        Text(
                                          a['subtitle']?.toString() ?? '',
                                          style: const TextStyle(color: NexoraColors.mutedText, fontSize: 12.5),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 12),
                              Row(
                                children: [
                                  Expanded(
                                    child: OutlinedButton(
                                      onPressed: () => _decideLeave(a['id'].toString(), 'reject'),
                                      child: Text(s.reject),
                                    ),
                                  ),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: FilledButton(
                                      onPressed: () => _decideLeave(a['id'].toString(), 'approve'),
                                      child: Text(s.approve),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  const SizedBox(height: 14),
                ],
                NexoraSectionHeader(title: s.modWorkflows),
                const SizedBox(height: 10),
                Row(
                  children: [
                    for (final f in ['ALL', 'OPEN', 'DONE']) ...[
                      ChoiceChip(
                        label: Text(f, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                        selected: _filter == f,
                        onSelected: (_) => setState(() => _filter = f),
                      ),
                      const SizedBox(width: 8),
                    ],
                  ],
                ),
                const SizedBox(height: 10),
                for (final t in tasks)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Card(
                      child: ListTile(
                        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                        onTap: () => _toggleTask(t['id'].toString(), t['status']?.toString() ?? 'OPEN'),
                        leading: Icon(
                          t['status'] == 'DONE' ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
                          color: t['status'] == 'DONE' ? NexoraColors.success : NexoraColors.primaryBlue,
                        ),
                        title: Text(
                          t['title']?.toString() ?? '',
                          style: TextStyle(
                            fontWeight: FontWeight.w600,
                            decoration: t['status'] == 'DONE' ? TextDecoration.lineThrough : null,
                          ),
                        ),
                        subtitle: Text(
                          '${t['type'] ?? 'TASK'}'
                          '${t['assigneeName'] != null ? ' · ${t['assigneeName']}' : ''}',
                          style: const TextStyle(fontSize: 12),
                        ),
                        trailing: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(
                            color: (t['status'] == 'DONE' ? NexoraColors.success : NexoraColors.warning)
                                .withValues(alpha: 0.12),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Text(
                            t['status']?.toString() ?? 'OPEN',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w700,
                              color: t['status'] == 'DONE' ? NexoraColors.success : NexoraColors.warning,
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}
