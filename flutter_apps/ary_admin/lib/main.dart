import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'screens/admin_tabs.dart';
import 'services/admin_api.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await AryAdminApi.restoreSession();
  runApp(const AryAdminApp());
}

class AryAdminApp extends StatelessWidget {
  const AryAdminApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ARY Admin',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: kAdminSlate,
          primary: kAdminSlate,
          secondary: kAdminRose,
        ),
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
      ),
      home: const AdminShell(),
    );
  }
}

class AdminShell extends StatefulWidget {
  const AdminShell({super.key});

  @override
  State<AdminShell> createState() => _AdminShellState();
}

class _AdminShellState extends State<AdminShell> with WidgetsBindingObserver {
  final List<int> _tabHistory = [];
  DateTime? _lastBackAt;
  int _tabIndex = 0;
  Timer? _pollTimer;
  bool _syncing = false;
  final Set<String> _busyKeys = {};

  void _switchTab(int i) {
    if (i == _tabIndex) {
      if (_isSignedIn && (i <= 1 || i == 4)) _loadData(silent: true);
      return;
    }
    _tabHistory.add(_tabIndex);
    setState(() => _tabIndex = i);
    if (_isSignedIn && (i <= 1 || i == 4)) _loadData(silent: true);
  }

  void _handleBack() {
    if (_tabHistory.isNotEmpty) {
      setState(() => _tabIndex = _tabHistory.removeLast());
      return;
    }
    if (_tabIndex != 0) {
      setState(() => _tabIndex = 0);
      return;
    }
    final now = DateTime.now();
    if (_lastBackAt != null && now.difference(_lastBackAt!).inMilliseconds < 2000) {
      SystemNavigator.pop();
      return;
    }
    _lastBackAt = now;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Press back again to exit ARY Admin'), duration: Duration(seconds: 2)),
    );
  }
  bool _loading = false;
  String? _loadError;

  Map<String, dynamic> _executive = {};
  List<dynamic> _users = [];
  List<dynamic> _driverApps = [];
  List<dynamic> _roleApps = [];
  List<dynamic> _serviceRequests = [];

  String _verifyType = 'all'; // all | driver | provider | service
  String _verifyStatus = 'pending'; // pending | all | approved | rejected

  bool get _isSignedIn =>
      AryAdminApi.token != null &&
      AryAdminApi.currentUser != null &&
      AryAdminApi.currentUser!['accountType'] == 'admin';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (_isSignedIn) {
      _connectAndLoad();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _isSignedIn) {
      _loadData(silent: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    AryAdminApi.disconnectSocket();
    super.dispose();
  }

  void _connectAndLoad() {
    AryAdminApi.connectSocket(onRefresh: () {
      if (mounted) _loadData(silent: true);
    });
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 6), (_) {
      if (mounted && _isSignedIn) _loadData(silent: true);
    });
    _loadData();
  }

  Future<void> _loadData({bool silent = false}) async {
    if (!_isSignedIn) return;
    if (silent && (_syncing || _busyKeys.isNotEmpty)) return;
    _syncing = true;
    if (!silent) {
      setState(() {
        _loading = true;
        _loadError = null;
      });
    }
    try {
      final res = await Future.wait([
        AryAdminApi.fetchVerificationQueue(),
        AryAdminApi.fetchExecutiveDashboard().catchError((_) => <String, dynamic>{}),
      ]);
      if (!mounted || (silent && _busyKeys.isNotEmpty)) return;
      final queueData = res[0];
      final exec = res[1];
      setState(() {
        _users = (queueData['users'] as List<dynamic>?) ?? [];
        _driverApps = (queueData['driverApps'] as List<dynamic>?) ?? [];
        _roleApps = (queueData['roleApps'] as List<dynamic>?) ?? [];
        _serviceRequests = (queueData['serviceRequests'] as List<dynamic>?) ?? [];
        if (exec.isNotEmpty) {
          _executive = Map<String, dynamic>.from((exec['executive'] as Map?) ?? exec);
        }
        _loadError = null;
      });
    } catch (e) {
      if (mounted && !silent) {
        setState(() => _loadError = e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      _syncing = false;
      if (mounted && !silent) setState(() => _loading = false);
    }
  }

  Future<void> _showSignInSheet() async {
    final identCtrl = TextEditingController();
    final passCtrl = TextEditingController();
    bool submitting = false;
    String? formError;

    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModal) => Padding(
          padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Super Admin Sign In', style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              const Text('Sign in using your configured Super Admin email/phone & password.', style: TextStyle(fontSize: 12.5, color: Colors.black54)),
              const SizedBox(height: 14),
              TextField(controller: identCtrl, decoration: const InputDecoration(labelText: 'Admin Email or Mobile', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: passCtrl, obscureText: true, decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder())),
              if (formError != null) ...[
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(color: const Color(0xFFFEF2F2), borderRadius: BorderRadius.circular(10), border: Border.all(color: const Color(0xFFFCA5A5))),
                  child: Text(formError!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 13)),
                ),
              ],
              const SizedBox(height: 14),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: kAdminRose, padding: const EdgeInsets.symmetric(vertical: 14)),
                onPressed: submitting
                    ? null
                    : () async {
                        setModal(() {
                          submitting = true;
                          formError = null;
                        });
                        try {
                          await AryAdminApi.login(identCtrl.text, passCtrl.text);
                          if (ctx.mounted) Navigator.pop(ctx, true);
                        } catch (e) {
                          setModal(() {
                            formError = e.toString().replaceFirst('Exception: ', '');
                            submitting = false;
                          });
                        }
                      },
                child: submitting
                    ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('Unlock Admin Console'),
              ),
            ],
          ),
        ),
      ),
    );
    if (ok == true) _connectAndLoad();
  }

  List<Map<String, dynamic>> _buildUnifiedQueue() {
    final list = <Map<String, dynamic>>[];

    for (final raw in _driverApps) {
      if (raw is! Map) continue;
      list.add({
        'kind': 'driver',
        'rawId': raw['id'].toString(),
        'title': raw['driverName']?.toString() ?? raw['userId']?.toString() ?? 'Driver',
        'subtitle': '${raw['driverType'] ?? 'ride'} • NIC: ${raw['nicNumber'] ?? '—'}',
        'phone': raw['phone']?.toString() ?? '—',
        'status': raw['status']?.toString() ?? 'pending',
        'location': raw['location']?.toString() ?? '',
      });
    }

    for (final raw in _roleApps) {
      if (raw is! Map) continue;
      final app = (raw['application'] as Map?) ?? {};
      final details = (app['details'] as Map?) ?? {};
      final role = raw['role']?.toString() ?? 'provider';
      list.add({
        'kind': 'role',
        'rawId': raw['userId'].toString(),
        'role': role,
        'title': raw['fullName']?.toString() ?? 'Applicant',
        'subtitle': 'Role: $role • NIC: ${details['nicNumber'] ?? '—'}',
        'phone': raw['phone']?.toString() ?? raw['email']?.toString() ?? '—',
        'status': app['status']?.toString() ?? raw['status']?.toString() ?? 'pending',
        'location': details['location']?.toString() ?? '',
      });
    }

    for (final raw in _users) {
      if (raw is! Map || raw['accountType'] != 'provider' || raw['status'] != 'pending') continue;
      final uid = raw['id'].toString();
      if (list.any((item) => item['rawId'] == uid)) continue;
      list.add({
        'kind': 'provider',
        'rawId': uid,
        'title': raw['fullName']?.toString() ?? 'Provider',
        'subtitle': '${raw['categoryName'] ?? 'Service'} • NIC: ${raw['nicNumber'] ?? '—'}',
        'phone': raw['phone']?.toString() ?? '—',
        'status': 'pending',
        'location': raw['location']?.toString() ?? '',
      });
    }

    for (final raw in _serviceRequests) {
      if (raw is! Map) continue;
      list.add({
        'kind': 'service',
        'rawId': raw['id'].toString(),
        'userId': raw['providerId'].toString(),
        'title': raw['serviceName']?.toString() ?? 'Service Request',
        'subtitle': '${raw['providerName'] ?? 'Provider'} • ${raw['categoryName'] ?? ''} • LKR ${raw['baseCharge'] ?? 0}',
        'phone': raw['description']?.toString() ?? '',
        'status': raw['status']?.toString() ?? 'pending',
        'location': '',
      });
    }

    return list.where((item) {
      final typeOk = _verifyType == 'all' ||
          (_verifyType == 'driver' && (item['kind'] == 'driver' || item['role'] == 'driver')) ||
          (_verifyType == 'provider' && (item['kind'] == 'provider' || item['role'] == 'provider')) ||
          (_verifyType == 'service' && item['kind'] == 'service');
      final statusOk = _verifyStatus == 'all' || item['status'] == _verifyStatus;
      return typeOk && statusOk;
    }).toList();
  }

  String _queueItemKey(Map<String, dynamic> item) =>
      '${item['kind']}:${item['rawId']}:${item['role'] ?? ''}:${item['userId'] ?? ''}';

  void _applyOptimisticDecision(Map<String, dynamic> item, String decision) {
    final kind = item['kind'];
    final rawId = item['rawId'].toString();
    final role = item['role']?.toString() ?? '';
    final nextUserStatus = decision == 'approved' ? 'active' : 'rejected';

    if (kind == 'driver') {
      String? targetUserId;
      _driverApps = _driverApps.map((raw) {
        if (raw is Map && raw['id'].toString() == rawId) {
          targetUserId = raw['userId']?.toString();
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': decision};
        }
        return raw;
      }).toList();
      if (targetUserId != null) {
        _users = _users.map((raw) {
          if (raw is Map && raw['id'].toString() == targetUserId) {
            return <String, dynamic>{...Map<String, dynamic>.from(raw), 'driverApplicationStatus': decision};
          }
          return raw;
        }).toList();
        _roleApps = _roleApps.map((raw) {
          if (raw is Map && raw['userId'].toString() == targetUserId && raw['role'] == 'driver') {
            final app = Map<String, dynamic>.from((raw['application'] as Map?) ?? {});
            app['status'] = decision;
            return <String, dynamic>{...Map<String, dynamic>.from(raw), 'application': app, 'status': nextUserStatus};
          }
          return raw;
        }).toList();
      }
    } else if (kind == 'role') {
      _roleApps = _roleApps.map((raw) {
        if (raw is Map && raw['userId'].toString() == rawId && raw['role'] == role) {
          final app = Map<String, dynamic>.from((raw['application'] as Map?) ?? {});
          app['status'] = decision;
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'application': app, 'status': nextUserStatus};
        }
        return raw;
      }).toList();
      _users = _users.map((raw) {
        if (raw is Map && raw['id'].toString() == rawId) {
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': nextUserStatus};
        }
        return raw;
      }).toList();
      if (role == 'driver') {
        _driverApps = _driverApps.map((raw) {
          if (raw is Map && raw['userId'].toString() == rawId) {
            return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': decision};
          }
          return raw;
        }).toList();
      }
    } else if (kind == 'provider') {
      _users = _users.map((raw) {
        if (raw is Map && raw['id'].toString() == rawId) {
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': nextUserStatus};
        }
        return raw;
      }).toList();
      _roleApps = _roleApps.map((raw) {
        if (raw is Map && raw['userId'].toString() == rawId && raw['role'] == 'provider') {
          final app = Map<String, dynamic>.from((raw['application'] as Map?) ?? {});
          app['status'] = decision;
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'application': app, 'status': nextUserStatus};
        }
        return raw;
      }).toList();
    } else if (kind == 'service') {
      _serviceRequests = _serviceRequests.map((raw) {
        if (raw is Map && raw['id'].toString() == rawId) {
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': decision};
        }
        return raw;
      }).toList();
    }
  }

  Future<void> _decideQueueItem(Map<String, dynamic> item, String decision) async {
    final itemKey = _queueItemKey(item);
    if (_busyKeys.contains(itemKey)) return;

    String reason = '';
    if (decision == 'rejected') {
      final ctrl = TextEditingController();
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Rejection Reason'),
          content: TextField(controller: ctrl, decoration: const InputDecoration(hintText: 'Reason shown to applicant')),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: kAdminRose),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Reject'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
      reason = ctrl.text.trim();
    }

    final prevUsers = List<dynamic>.from(_users);
    final prevDriverApps = List<dynamic>.from(_driverApps);
    final prevRoleApps = List<dynamic>.from(_roleApps);
    final prevServiceRequests = List<dynamic>.from(_serviceRequests);

    setState(() {
      _busyKeys.add(itemKey);
      _applyOptimisticDecision(item, decision);
    });

    try {
      final kind = item['kind'];
      if (kind == 'driver') {
        await AryAdminApi.decideDriverApp(item['rawId'], decision, reason: reason);
      } else if (kind == 'role') {
        await AryAdminApi.decideRoleApp(item['rawId'], item['role'], decision, reason: reason);
      } else if (kind == 'provider') {
        await AryAdminApi.updateUserStatus(item['rawId'], decision == 'approved' ? 'active' : 'rejected', reason: reason);
      } else if (kind == 'service') {
        await AryAdminApi.decideServiceRequest(item['userId'], item['rawId'], decision);
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('${item['title']} marked $decision')),
        );
      }
      unawaited(_loadData(silent: true));
    } catch (e) {
      if (mounted) {
        setState(() {
          _users = prevUsers;
          _driverApps = prevDriverApps;
          _roleApps = prevRoleApps;
          _serviceRequests = prevServiceRequests;
        });
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    } finally {
      if (mounted) setState(() => _busyKeys.remove(itemKey));
    }
  }

  @override
  Widget build(BuildContext context) {
    final pendingQueueCount = _buildUnifiedQueue().where((i) => i['status'] == 'pending').length;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _handleBack();
      },
      child: Scaffold(
      appBar: AppBar(
        backgroundColor: kAdminSlate,
        foregroundColor: Colors.white,
        title: Row(
          children: [
            Container(
              width: 30,
              height: 30,
              decoration: BoxDecoration(color: kAdminRose, borderRadius: BorderRadius.circular(8)),
              alignment: Alignment.center,
              child: const Text('A', style: TextStyle(fontWeight: FontWeight.w900)),
            ),
            const SizedBox(width: 10),
            const Text('ARY Admin', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 18)),
          ],
        ),
        actions: _isSignedIn
            ? [
                IconButton(onPressed: _loadData, icon: const Icon(Icons.refresh)),
              ]
            : [
                TextButton.icon(
                  onPressed: _showSignInSheet,
                  icon: const Icon(Icons.login, color: Colors.white, size: 18),
                  label: const Text('Sign In', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
                ),
              ],
      ),
      body: !_isSignedIn
          ? _buildGuestLanding()
          : IndexedStack(
              index: _tabIndex,
              children: [
                _buildPulseTab(pendingQueueCount),
                _buildVerifyTab(),
                AdminDispatchTab(isActive: _tabIndex == 2),
                AdminFinanceTab(isActive: _tabIndex == 3, onChanged: () => _loadData(silent: true)),
                AdminUsersTab(
                  users: _users,
                  onRefresh: _loadData,
                  onSignOut: () async {
                    await AryAdminApi.clearSession();
                    if (mounted) setState(() => _tabIndex = 0);
                  },
                ),
              ],
            ),
      bottomNavigationBar: !_isSignedIn
          ? null
          : NavigationBar(
              selectedIndex: _tabIndex,
              onDestinationSelected: _switchTab,
              destinations: [
                const NavigationDestination(icon: Icon(Icons.analytics_outlined), selectedIcon: Icon(Icons.analytics), label: 'Pulse'),
                NavigationDestination(
                  icon: Badge(
                    isLabelVisible: pendingQueueCount > 0,
                    label: Text('$pendingQueueCount'),
                    child: const Icon(Icons.verified_user_outlined),
                  ),
                  selectedIcon: const Icon(Icons.verified_user),
                  label: 'Verify',
                ),
                const NavigationDestination(icon: Icon(Icons.map_outlined), selectedIcon: Icon(Icons.map), label: 'Dispatch'),
                const NavigationDestination(icon: Icon(Icons.account_balance_outlined), selectedIcon: Icon(Icons.account_balance), label: 'Finance'),
                const NavigationDestination(icon: Icon(Icons.group_outlined), selectedIcon: Icon(Icons.group), label: 'Users'),
              ],
            ),
      ),
    );
  }

  Widget _buildGuestLanding() {
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Container(
          padding: const EdgeInsets.all(22),
          decoration: BoxDecoration(
            gradient: const LinearGradient(colors: [Color(0xFF0F172A), Color(0xFF1E293B)]),
            borderRadius: BorderRadius.circular(24),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                decoration: BoxDecoration(color: kAdminRose.withValues(alpha: 0.2), borderRadius: BorderRadius.circular(20)),
                child: const Text('SUPER ADMIN COMMAND CENTER', style: TextStyle(color: Color(0xFFFDA4AF), fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 0.7)),
              ),
              const SizedBox(height: 14),
              const Text('Platform Control & Live Oversight', style: TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w900, height: 1.15)),
              const SizedBox(height: 10),
              const Text(
                'Approve Sri Lanka KYC applicants, monitor live fleet coordinates, verify commission bank slips & arbitrate disputes smoothly on mobile.',
                style: TextStyle(color: Colors.white70, fontSize: 14, height: 1.4),
              ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(backgroundColor: kAdminRose, padding: const EdgeInsets.symmetric(vertical: 14)),
                  onPressed: _showSignInSheet,
                  icon: const Icon(Icons.shield_outlined),
                  label: const Text('Sign In to Admin Console', style: TextStyle(fontWeight: FontWeight.w800)),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        _guestCard(Icons.verified_user_outlined, 'KYC & Partner Approvals', 'Review Provider NICs, NSN numbers, Driver applications & service upgrades in 1 tap.'),
        const SizedBox(height: 10),
        _guestCard(Icons.map_outlined, 'Live OpenStreetMap Fleet Radar', 'Inspect live driver GPS coordinates and trip queues in real time.'),
        const SizedBox(height: 10),
        _guestCard(Icons.account_balance_outlined, 'Cash Ledger & Remittances', 'Reconcile cash commissions, CEFT payouts & booking disputes cleanly.'),
      ],
    );
  }

  Widget _guestCard(IconData icon, String title, String desc) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
      child: Row(
        children: [
          CircleAvatar(backgroundColor: const Color(0xFFFFE4E6), child: Icon(icon, color: kAdminRose)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5)),
                const SizedBox(height: 2),
                Text(desc, style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildPulseTab(int pendingKycCount) {
    final financials = _executive['financials'] is Map
        ? Map<String, dynamic>.from(_executive['financials'] as Map)
        : <String, dynamic>{};
    final ops = _executive['operations'] is Map
        ? Map<String, dynamic>.from(_executive['operations'] as Map)
        : <String, dynamic>{};
    final counts = _executive['users'] is Map
        ? Map<String, dynamic>.from(_executive['users'] as Map)
        : <String, dynamic>{};

    return RefreshIndicator(
      onRefresh: _loadData,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (_loadError != null)
            Container(
              margin: const EdgeInsets.only(bottom: 12),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: const Color(0xFFFEF2F2), borderRadius: BorderRadius.circular(12)),
              child: Text(_loadError!, style: const TextStyle(color: Color(0xFF991B1B))),
            ),
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              gradient: const LinearGradient(colors: [Color(0xFF0F172A), Color(0xFF1E293B)]),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('GROSS PLATFORM VOLUME', style: TextStyle(color: Colors.white60, fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 0.7)),
                const SizedBox(height: 6),
                Text(formatLkr(financials['totalVolume'] ?? 0), style: const TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.w900)),
                const SizedBox(height: 6),
                Text(
                  'Platform Fees: ${formatLkr(financials['platformFees'] ?? 0)}  •  Settled: ${formatLkr(financials['totalSettled'] ?? financials['escrowLocked'] ?? 0)}',
                  style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          if (_loading && _users.isEmpty) const LinearProgressIndicator(),
          const SizedBox(height: 4),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 1.55,
            children: [
              _statTile('Pending KYC', '$pendingKycCount', Icons.verified_user_outlined, kAdminRose, onTap: () => setState(() => _tabIndex = 1)),
              _statTile('Active Dispatches', '${ops['activeDispatches'] ?? 0}', Icons.local_taxi_outlined, kAdminEmerald, onTap: () => setState(() => _tabIndex = 2)),
              _statTile('Open Disputes', '${ops['activeDisputes'] ?? 0}', Icons.gavel_outlined, const Color(0xFFB45309), onTap: () => setState(() => _tabIndex = 3)),
              _statTile('Total Accounts', '${_users.length}', Icons.group_outlined, const Color(0xFF0369A1), onTap: () => setState(() => _tabIndex = 4)),
            ],
          ),
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceAround,
              children: [
                _roleMini('Customers', '${counts['customers'] ?? _users.where((u) => u['accountType'] == 'customer').length}'),
                _roleMini('Providers', '${counts['providers'] ?? _users.where((u) => u['accountType'] == 'provider').length}'),
                _roleMini('Drivers', '${counts['drivers'] ?? _users.where((u) => u['accountType'] == 'driver').length}'),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _statTile(String label, String val, IconData icon, Color accent, {VoidCallback? onTap}) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(16),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Icon(icon, color: accent, size: 22),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(val, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
                Text(label, style: const TextStyle(fontSize: 11.5, color: Colors.black54, fontWeight: FontWeight.w600)),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _roleMini(String label, String count) {
    return Column(
      children: [
        Text(count, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
        Text(label, style: const TextStyle(fontSize: 12, color: Colors.black54)),
      ],
    );
  }

  Widget _buildVerifyTab() {
    final queue = _buildUnifiedQueue();
    return Column(
      children: [
        SizedBox(
          height: 50,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
            children: ['all', 'driver', 'provider', 'service'].map((t) {
              return Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(
                  label: Text(t == 'service' ? 'EXTRA SERVICES' : t.toUpperCase()),
                  selected: _verifyType == t,
                  onSelected: (_) => setState(() => _verifyType = t),
                ),
              );
            }).toList(),
          ),
        ),
        SizedBox(
          height: 44,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            children: ['pending', 'all', 'approved', 'rejected'].map((st) {
              return Padding(
                padding: const EdgeInsets.only(right: 8),
                child: FilterChip(
                  label: Text(st.toUpperCase()),
                  selected: _verifyStatus == st,
                  onSelected: (_) => setState(() => _verifyStatus = st),
                ),
              );
            }).toList(),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: _loadData,
            child: queue.isEmpty
                ? ListView(
                    children: const [
                      SizedBox(height: 90),
                      Center(child: Text('Verification queue is clear for this filter.', style: TextStyle(color: Colors.black54))),
                    ],
                  )
                : ListView.separated(
                    padding: const EdgeInsets.all(16),
                    itemCount: queue.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (_, i) {
                      final item = queue[i];
                      final isPending = item['status'] == 'pending';
                      return Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Expanded(child: Text(item['title'], style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15))),
                                adminStatusPill(item['status']),
                              ],
                            ),
                            const SizedBox(height: 4),
                            Text(item['subtitle'], style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Colors.black87)),
                            const SizedBox(height: 2),
                            Text('${item['phone']} ${(item['location'] as String).isNotEmpty ? '• ${item['location']}' : ''}', style: const TextStyle(fontSize: 12, color: Colors.black54)),
                            if (isPending) ...[
                              const SizedBox(height: 10),
                              Builder(builder: (_) {
                                final busy = _busyKeys.contains(_queueItemKey(item));
                                return Row(
                                  children: [
                                    FilledButton.icon(
                                      style: FilledButton.styleFrom(backgroundColor: kAdminEmerald),
                                      onPressed: busy ? null : () => _decideQueueItem(item, 'approved'),
                                      icon: busy
                                          ? const SizedBox(
                                              width: 14,
                                              height: 14,
                                              child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                                            )
                                          : const Icon(Icons.check, size: 16),
                                      label: Text(busy ? 'Approving...' : 'Approve'),
                                    ),
                                    const SizedBox(width: 8),
                                    OutlinedButton.icon(
                                      style: OutlinedButton.styleFrom(foregroundColor: kAdminRose),
                                      onPressed: busy ? null : () => _decideQueueItem(item, 'rejected'),
                                      icon: const Icon(Icons.close, size: 16),
                                      label: const Text('Reject'),
                                    ),
                                  ],
                                );
                              }),
                            ],
                          ],
                        ),
                      );
                    },
                  ),
          ),
        ),
      ],
    );
  }
}
