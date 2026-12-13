import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'screens/provider_tabs.dart';
import 'services/provider_api.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await AryProviderApi.restoreSession();
  runApp(const AryProviderApp());
}

class AryProviderApp extends StatelessWidget {
  const AryProviderApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ARY Provider',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: kEmerald,
          primary: kEmerald,
        ),
        scaffoldBackgroundColor: const Color(0xFFFBFAF7),
      ),
      home: const ProviderShell(),
    );
  }
}

class ProviderShell extends StatefulWidget {
  const ProviderShell({super.key});

  @override
  State<ProviderShell> createState() => _ProviderShellState();
}

class _ProviderShellState extends State<ProviderShell> with WidgetsBindingObserver {
  final List<int> _tabHistory = [];
  DateTime? _lastBackAt;
  int _tabIndex = 0;

  void _switchTab(int i) {
    if (i == _tabIndex) {
      if (_isSignedIn && i <= 1) _loadData(silent: true);
      return;
    }
    _tabHistory.add(_tabIndex);
    setState(() => _tabIndex = i);
    if (_isSignedIn && i <= 1) _loadData(silent: true);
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
      const SnackBar(content: Text('Press back again to exit ARY Provider'), duration: Duration(seconds: 2)),
    );
  }
  bool _loading = false;
  bool _syncing = false;
  bool _isOnline = false;
  String _jobFilter = 'all';
  Map<String, dynamic> _kpis = {};
  Map<String, dynamic> _provider = {};
  List<dynamic> _jobs = [];
  String? _loadError;
  Timer? _pollTimer;
  bool _foreground = true;
  final Set<String> _busyJobIds = {};

  bool get _isSignedIn => AryProviderApi.token != null && AryProviderApi.currentUser != null;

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
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && _isSignedIn) {
      _loadData(silent: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    AryProviderApi.disconnectSocket();
    super.dispose();
  }

  void _connectAndLoad() {
    AryProviderApi.connectSocket(onRefresh: () {
      if (mounted) _loadData(silent: true);
    });
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (mounted && _foreground && _isSignedIn && _tabIndex <= 1) _loadData(silent: true);
    });
    _loadData();
  }

  Future<void> _loadData({bool silent = false}) async {
    if (!_isSignedIn) return;
    if (silent && (_syncing || _busyJobIds.isNotEmpty)) return;
    _syncing = true;
    if (!silent) {
      setState(() {
        _loading = true;
        _loadError = null;
      });
    }
    try {
      final res = await Future.wait([
        AryProviderApi.fetchDashboard(),
        AryProviderApi.fetchJobs(status: _jobFilter),
      ]);
      if (!mounted || (silent && _busyJobIds.isNotEmpty)) return;
      final dash = res[0] as Map<String, dynamic>;
      final prov = Map<String, dynamic>.from((dash['provider'] as Map?) ?? AryProviderApi.currentUser ?? {});
      setState(() {
        _provider = prov;
        _kpis = Map<String, dynamic>.from((dash['kpis'] as Map?) ?? {});
        _isOnline = prov['isOnline'] == true;
        _jobs = res[1] as List<dynamic>;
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

  Future<void> _toggleOnline(bool value) async {
    setState(() => _isOnline = value);
    try {
      await AryProviderApi.updateStatus(isOnline: value);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(value ? 'You are now ONLINE for customer bookings' : 'You are now OFFLINE')),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _isOnline = !value);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _showAuthSheet({bool initialRegister = false}) async {
    await AryProviderApi.fetchServiceCategories();
    if (!mounted) return;
    bool isRegister = initialRegister;
    bool submitting = false;
    String? formError;
    String? successMsg;
    final availableCategories = AryProviderApi.dynamicServiceCategories.isNotEmpty
        ? AryProviderApi.dynamicServiceCategories
        : AryProviderApi.serviceCategories;
    String category = availableCategories.containsKey('electrical-repair')
        ? 'electrical-repair'
        : availableCategories.keys.first;
    String operatingMode = 'mobile';

    final identCtrl = TextEditingController();
    final passCtrl = TextEditingController();
    final nameCtrl = TextEditingController();
    final phoneCtrl = TextEditingController();
    final emailCtrl = TextEditingController();
    final locationCtrl = TextEditingController();
    final nicCtrl = TextEditingController();
    final nsnCtrl = TextEditingController();
    final chargeCtrl = TextEditingController();
    final newSvcCtrl = TextEditingController();
    final newSvcDescCtrl = TextEditingController();

    final loggedIn = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModal) => Padding(
          padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  isRegister ? 'Apply as ARY Service Provider' : 'Partner Hub Sign In',
                  style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 12),
                SegmentedButton<bool>(
                  segments: const [
                    ButtonSegment(value: false, label: Text('Sign In')),
                    ButtonSegment(value: true, label: Text('Apply as Provider')),
                  ],
                  selected: {isRegister},
                  onSelectionChanged: submitting
                      ? null
                      : (v) => setModal(() {
                            isRegister = v.first;
                            formError = null;
                            successMsg = null;
                          }),
                ),
                const SizedBox(height: 14),
                if (isRegister) ...[
                  TextField(controller: nameCtrl, decoration: const InputDecoration(labelText: 'Business / Full Name', border: OutlineInputBorder())),
                  const SizedBox(height: 10),
                  TextField(controller: phoneCtrl, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Mobile Number (e.g. 0771234567)', border: OutlineInputBorder())),
                  const SizedBox(height: 10),
                  TextField(controller: emailCtrl, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(labelText: 'Email (Optional)', border: OutlineInputBorder())),
                  const SizedBox(height: 10),
                  _DistrictCityField(
                    controller: locationCtrl,
                    labelText: 'Service City / District (25 Districts)',
                  ),
                  const SizedBox(height: 10),
                  DropdownButtonFormField<String>(
                    initialValue: category,
                    decoration: const InputDecoration(labelText: 'Primary Category', border: OutlineInputBorder()),
                    items: [
                      ...availableCategories.entries
                          .map((e) => DropdownMenuItem(value: e.key, child: Text(e.value))),
                      const DropdownMenuItem(
                        value: '__new__',
                        child: Text('+ Propose New Service / Category', style: TextStyle(fontWeight: FontWeight.w700, color: kEmerald)),
                      ),
                    ],
                    onChanged: (v) {
                      if (v != null) setModal(() => category = v);
                    },
                  ),
                  if (category == '__new__') ...[
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: kEmeraldLight,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: const Color(0xFF86EFAC)),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const Text(
                            'Once ARY Admin approves your application, this new service category will appear in the Customer App.',
                            style: TextStyle(fontSize: 11.5, color: kEmerald, fontWeight: FontWeight.w600),
                          ),
                          const SizedBox(height: 8),
                          TextField(
                            controller: newSvcCtrl,
                            onChanged: (_) => setModal(() {}),
                            decoration: const InputDecoration(
                              labelText: 'New Service / Category Name *',
                              hintText: 'e.g. CCTV Installation, Pest Control',
                              filled: true,
                              fillColor: Colors.white,
                              border: OutlineInputBorder(),
                            ),
                          ),
                          const SizedBox(height: 8),
                          TextField(
                            controller: newSvcDescCtrl,
                            maxLines: 2,
                            decoration: const InputDecoration(
                              labelText: 'Short Service Description (Optional)',
                              hintText: 'Briefly describe what you offer in this category',
                              filled: true,
                              fillColor: Colors.white,
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 10),
                  const Text('Operating Mode', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 8,
                    children: [
                      for (final mode in ['mobile', 'shop', 'online'])
                        ChoiceChip(
                          label: Text(mode.toUpperCase()),
                          selected: operatingMode == mode,
                          onSelected: (_) => setModal(() => operatingMode = mode),
                        ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(child: TextField(controller: nicCtrl, decoration: const InputDecoration(labelText: 'Sri Lanka NIC', border: OutlineInputBorder()))),
                      const SizedBox(width: 10),
                      Expanded(child: TextField(controller: nsnCtrl, decoration: const InputDecoration(labelText: 'NSN / BR (Optional)', border: OutlineInputBorder()))),
                    ],
                  ),
                  const SizedBox(height: 10),
                  TextField(controller: chargeCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Starting Charge LKR (Optional)', border: OutlineInputBorder())),
                  const SizedBox(height: 10),
                ] else ...[
                  TextField(controller: identCtrl, decoration: const InputDecoration(labelText: 'Mobile Number or Email', border: OutlineInputBorder())),
                  const SizedBox(height: 10),
                ],
                TextField(
                  controller: passCtrl,
                  obscureText: true,
                  decoration: InputDecoration(
                    labelText: isRegister ? 'Password (min 8 chars)' : 'Password',
                    border: const OutlineInputBorder(),
                  ),
                ),
                if (formError != null) ...[
                  const SizedBox(height: 10),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEF2F2),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: const Color(0xFFFCA5A5)),
                    ),
                    child: Text(formError!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 13)),
                  ),
                ],
                if (successMsg != null) ...[
                  const SizedBox(height: 10),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: kEmeraldLight,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: const Color(0xFF86EFAC)),
                    ),
                    child: Text(successMsg!, style: const TextStyle(color: kEmerald, fontSize: 13)),
                  ),
                ],
                const SizedBox(height: 14),
                FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: kEmerald, padding: const EdgeInsets.symmetric(vertical: 14)),
                  onPressed: submitting
                      ? null
                      : () async {
                          setModal(() {
                            submitting = true;
                            formError = null;
                            successMsg = null;
                          });
                          try {
                            if (isRegister) {
                              if (category == '__new__' && newSvcCtrl.text.trim().length < 2) {
                                setModal(() {
                                  submitting = false;
                                  formError = 'Please enter a valid new service / category name (at least 2 characters).';
                                });
                                return;
                              }
                              final res = await AryProviderApi.registerProvider(
                                fullName: nameCtrl.text,
                                phone: phoneCtrl.text,
                                email: emailCtrl.text,
                                location: locationCtrl.text,
                                category: category,
                                proposedServiceName: category == '__new__' ? newSvcCtrl.text.trim() : '',
                                proposedServiceDescription: category == '__new__' ? newSvcDescCtrl.text.trim() : '',
                                operatingMode: operatingMode,
                                nicNumber: nicCtrl.text,
                                nsnNumber: nsnCtrl.text,
                                baseCharge: chargeCtrl.text,
                                password: passCtrl.text,
                              );
                              setModal(() {
                                submitting = false;
                                successMsg = (res['message']?.toString().isNotEmpty == true)
                                    ? res['message'].toString()
                                    : 'Application submitted! Awaiting ARY Admin KYC approval before sign in.';
                              });
                            } else {
                              await AryProviderApi.login(identCtrl.text, passCtrl.text);
                              if (ctx.mounted) Navigator.pop(ctx, true);
                            }
                          } catch (e) {
                            setModal(() {
                              formError = e.toString().replaceFirst('Exception: ', '');
                              submitting = false;
                            });
                          }
                        },
                  child: submitting
                      ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : Text(isRegister ? 'Submit Partner Application' : 'Sign In'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (loggedIn == true) _connectAndLoad();
  }

  Future<void> _openNotifications() async {
    List<dynamic> list = [];
    try {
      list = await AryProviderApi.fetchNotifications();
    } catch (_) {}
    if (!mounted) return;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text('Notifications', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                TextButton(
                  onPressed: () async {
                    await AryProviderApi.markAllNotificationsRead();
                    if (ctx.mounted) Navigator.pop(ctx);
                  },
                  child: const Text('Mark all read'),
                ),
              ],
            ),
            const SizedBox(height: 8),
            if (list.isEmpty)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Text('No notifications yet.', style: TextStyle(color: Colors.black54)),
              )
            else
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: list.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (_, i) {
                    final n = list[i] as Map<String, dynamic>;
                    return ListTile(
                      title: Text(n['title']?.toString() ?? 'Update', style: const TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: Text(n['message']?.toString() ?? ''),
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _jobAction(
    String jobId,
    Future<void> Function() fn,
    String successText, {
    String? optimisticStatus,
    bool markCash = false,
  }) async {
    if (_busyJobIds.contains(jobId)) return;
    final prevJobs = List<dynamic>.from(_jobs);
    setState(() {
      _busyJobIds.add(jobId);
      if (optimisticStatus != null || markCash) {
        _jobs = _jobs.map((raw) {
          if (raw is Map && raw['id']?.toString() == jobId) {
            return <String, dynamic>{
              ...Map<String, dynamic>.from(raw),
              'status': ?optimisticStatus,
              if (markCash) 'paymentStatus': 'cash_collected',
            };
          }
          return raw;
        }).toList();
      }
    });
    try {
      await fn();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(successText)));
      }
      unawaited(_loadData(silent: true));
    } catch (e) {
      if (mounted) {
        setState(() => _jobs = prevJobs);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _busyJobIds.remove(jobId));
    }
  }

  Future<void> _openQuoteSheet(Map<String, dynamic> job) async {
    final amtCtrl = TextEditingController();
    final descCtrl = TextEditingController();
    String? err;
    bool sending = false;

    final sent = await showModalBottomSheet<bool>(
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
              Text('Send Quote • ${job['serviceName'] ?? 'Job'}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              const SizedBox(height: 12),
              TextField(controller: amtCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Quote Amount (LKR)', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: descCtrl, maxLines: 2, decoration: const InputDecoration(labelText: 'Work Scope & Materials', border: OutlineInputBorder())),
              if (err != null) ...[
                const SizedBox(height: 8),
                Text(err!, style: const TextStyle(color: Color(0xFFB91C1C))),
              ],
              const SizedBox(height: 14),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: kEmerald, padding: const EdgeInsets.symmetric(vertical: 14)),
                onPressed: sending
                    ? null
                    : () async {
                        setModal(() {
                          sending = true;
                          err = null;
                        });
                        try {
                          await AryProviderApi.sendQuote(
                            job['id'].toString(),
                            int.tryParse(amtCtrl.text.trim()) ?? 0,
                            descCtrl.text,
                          );
                          if (ctx.mounted) Navigator.pop(ctx, true);
                        } catch (e) {
                          setModal(() {
                            err = e.toString().replaceFirst('Exception: ', '');
                            sending = false;
                          });
                        }
                      },
                child: sending
                    ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('Send Quote'),
              ),
            ],
          ),
        ),
      ),
    );
    if (sent == true) _loadData();
  }

  @override
  Widget build(BuildContext context) {
    final user = _provider.isNotEmpty ? _provider : (AryProviderApi.currentUser ?? {});

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _handleBack();
      },
      child: Scaffold(
      appBar: AppBar(
        backgroundColor: kEmerald,
        foregroundColor: Colors.white,
        title: Row(
          children: [
            Container(
              width: 30,
              height: 30,
              decoration: BoxDecoration(color: Colors.white24, borderRadius: BorderRadius.circular(8)),
              alignment: Alignment.center,
              child: const Text('P', style: TextStyle(fontWeight: FontWeight.w900)),
            ),
            const SizedBox(width: 10),
            const Text('ARY Provider', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 18)),
          ],
        ),
        actions: _isSignedIn
            ? [
                IconButton(onPressed: _openNotifications, icon: const Icon(Icons.notifications_none)),
                Padding(
                  padding: const EdgeInsets.only(right: 10),
                  child: ActionChip(
                    backgroundColor: _isOnline ? const Color(0xFF16A34A) : Colors.white24,
                    side: BorderSide.none,
                    label: Text(
                      _isOnline ? 'ONLINE' : 'OFFLINE',
                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 11),
                    ),
                    onPressed: () => _toggleOnline(!_isOnline),
                  ),
                ),
              ]
            : [
                TextButton.icon(
                  onPressed: () => _showAuthSheet(initialRegister: false),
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
                _buildPulseTab(user),
                _buildJobsTab(),
                ProviderMartTab(isActive: _tabIndex == 2, onDataChanged: () => _loadData(silent: true)),
                ProviderWalletTab(isActive: _tabIndex == 3),
                ProviderProfileTab(
                  user: user,
                  isActive: _tabIndex == 4,
                  onSignOut: () async {
                    await AryProviderApi.clearSession();
                    if (mounted) {
                      setState(() {
                        _tabIndex = 0;
                        _jobs = [];
                        _kpis = {};
                        _provider = {};
                      });
                    }
                  },
                ),
              ],
            ),
      bottomNavigationBar: !_isSignedIn
          ? null
          : NavigationBar(
              selectedIndex: _tabIndex,
              onDestinationSelected: _switchTab,
              destinations: const [
                NavigationDestination(icon: Icon(Icons.dashboard_outlined), selectedIcon: Icon(Icons.dashboard), label: 'Pulse'),
                NavigationDestination(icon: Icon(Icons.work_outline), selectedIcon: Icon(Icons.work), label: 'Jobs'),
                NavigationDestination(icon: Icon(Icons.storefront_outlined), selectedIcon: Icon(Icons.storefront), label: 'Mart'),
                NavigationDestination(icon: Icon(Icons.account_balance_wallet_outlined), selectedIcon: Icon(Icons.account_balance_wallet), label: 'Wallet'),
                NavigationDestination(icon: Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: 'Profile'),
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
            gradient: const LinearGradient(colors: [Color(0xFF0F3D2E), kEmerald]),
            borderRadius: BorderRadius.circular(24),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                decoration: BoxDecoration(color: Colors.white12, borderRadius: BorderRadius.circular(20)),
                child: const Text('ARY SERVICE PARTNER HUB', style: TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 0.7)),
              ),
              const SizedBox(height: 14),
              const Text('Grow Your Business on Your Terms', style: TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w900, height: 1.15)),
              const SizedBox(height: 10),
              const Text(
                'Receive local customer bookings, send transparent LKR quotes, manage your ARY Mart store & track wallet earnings in real time.',
                style: TextStyle(color: Colors.white70, fontSize: 14, height: 1.4),
              ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: kEmerald, padding: const EdgeInsets.symmetric(vertical: 14)),
                  onPressed: () => _showAuthSheet(initialRegister: false),
                  icon: const Icon(Icons.login),
                  label: const Text('Sign In to Partner Hub', style: TextStyle(fontWeight: FontWeight.w800)),
                ),
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white54), padding: const EdgeInsets.symmetric(vertical: 14)),
                  onPressed: () => _showAuthSheet(initialRegister: true),
                  child: const Text('Apply as New Service Provider', style: TextStyle(fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        _featureCard(Icons.handyman_outlined, 'Direct Local Dispatches', '1-tap accept, decline, quote, start and complete customer bookings across Sri Lanka.'),
        const SizedBox(height: 10),
        _featureCard(Icons.storefront_outlined, 'ARY Mart & Shop Inventory', 'Manage grocery stock by weight, volume, packs or Litro/Laugfs gas cylinders.'),
        const SizedBox(height: 10),
        _featureCard(Icons.account_balance_wallet_outlined, 'Instant Cash & Ledger', 'Collect cash directly on job completion and track bank settlements clearly.'),
      ],
    );
  }

  Widget _featureCard(IconData icon, String title, String desc) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
      child: Row(
        children: [
          CircleAvatar(backgroundColor: kEmeraldLight, child: Icon(icon, color: kEmerald)),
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

  Widget _buildPulseTab(Map<String, dynamic> user) {
    final isPending = user['status'] != 'active';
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
          if (isPending)
            Container(
              margin: const EdgeInsets.only(bottom: 14),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(color: const Color(0xFFFEF3C7), borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFFCD34D))),
              child: const Row(
                children: [
                  Icon(Icons.hourglass_top, color: Color(0xFF92400E)),
                  SizedBox(width: 10),
                  Expanded(
                    child: Text('KYC Verification Pending — ARY Admin is reviewing your NIC & trade registration.', style: TextStyle(color: Color(0xFF92400E), fontWeight: FontWeight.w600)),
                  ),
                ],
              ),
            ),
          Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              gradient: const LinearGradient(colors: [Color(0xFF0F3D2E), kEmerald]),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Welcome, ${user['fullName'] ?? 'Partner'}', style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 4),
                      Text(
                        '${user['categoryName'] ?? 'Service Partner'} • ${formatLkr(_kpis['walletBalance'] ?? _kpis['totalEarnings'] ?? 0)}',
                        style: const TextStyle(color: Colors.white70, fontSize: 13),
                      ),
                    ],
                  ),
                ),
                Switch(
                  value: _isOnline,
                  activeThumbColor: Colors.white,
                  activeTrackColor: const Color(0xFF22C55E),
                  onChanged: _toggleOnline,
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 1.55,
            children: [
              _kpiCard('Pending Requests', '${_kpis['pendingJobs'] ?? 0}', Icons.notifications_active_outlined, kAmber),
              _kpiCard('Active In Progress', '${_kpis['inProgressJobs'] ?? 0}', Icons.engineering_outlined, kEmerald),
              _kpiCard('Completed Jobs', '${_kpis['completedJobs'] ?? 0}', Icons.check_circle_outline, const Color(0xFF0369A1)),
              _kpiCard('Partner Rating', '${_kpis['rating'] ?? 5.0} ★', Icons.star_outline, const Color(0xFFB45309)),
            ],
          ),
          const SizedBox(height: 16),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('Latest Service Requests', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              TextButton(onPressed: () => setState(() => _tabIndex = 1), child: const Text('See All')),
            ],
          ),
          if (_loading && _jobs.isEmpty)
            const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))
          else if (_jobs.where((j) => j is Map && !const {'cancelled', 'rejected'}.contains(j['status'])).isEmpty)
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
              child: const Text('No service bookings yet. Keep your status ONLINE to receive local customer requests.', style: TextStyle(color: Colors.black54)),
            )
          else
            ..._jobs
                .where((j) => j is Map && !const {'cancelled', 'rejected'}.contains(j['status']))
                .take(3)
                .map((j) => _jobCard(Map<String, dynamic>.from(j as Map))),
        ],
      ),
    );
  }

  Widget _kpiCard(String label, String value, IconData icon, Color accent) {
    return Container(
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
              Text(value, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
              Text(label, style: const TextStyle(fontSize: 11.5, color: Colors.black54, fontWeight: FontWeight.w600)),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildJobsTab() {
    const filters = [
      ('all', 'All'),
      ('pending', 'Pending'),
      ('in_progress', 'Active'),
      ('completed', 'Completed'),
    ];
    return Column(
      children: [
        SizedBox(
          height: 52,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            children: filters.map((f) {
              return Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(
                  label: Text(f.$2),
                  selected: _jobFilter == f.$1,
                  onSelected: (_) {
                    setState(() => _jobFilter = f.$1);
                    _loadData();
                  },
                ),
              );
            }).toList(),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: _loadData,
            child: Builder(builder: (_) {
              final visibleJobs = _jobs.where((j) => j is Map && !const {'cancelled', 'rejected'}.contains(j['status'])).toList();
              if (visibleJobs.isEmpty) {
                return ListView(
                  children: const [
                    SizedBox(height: 90),
                    Center(child: Text('No bookings match this filter.', style: TextStyle(color: Colors.black54))),
                  ],
                );
              }
              return ListView.builder(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
                itemCount: visibleJobs.length,
                itemBuilder: (_, i) => _jobCard(Map<String, dynamic>.from(visibleJobs[i] as Map)),
              );
            }),
          ),
        ),
      ],
    );
  }

  Widget _jobCard(Map<String, dynamic> j) {
    final id = j['id'].toString();
    final status = j['status']?.toString() ?? 'pending';
    final amount = num.tryParse('${j['baseAmount'] ?? 0}') ?? 0;
    final resched = j['rescheduleRequest'] as Map<String, dynamic>?;

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(child: Text(j['serviceName']?.toString() ?? j['categoryName']?.toString() ?? 'Service', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15))),
              statusPill(status),
            ],
          ),
          const SizedBox(height: 6),
          Text('👤 ${j['customerName'] ?? 'Customer'}  •  ${j['customerPhone'] ?? ''}', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          Text('📍 ${j['serviceAddress'] ?? 'Sri Lanka'}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
          if ((j['problemDescription']?.toString() ?? '').isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(j['problemDescription'].toString(), style: const TextStyle(fontSize: 12.5)),
          ],
          const SizedBox(height: 6),
          Text(
            amount > 0 ? formatLkr(amount) : (j['baseCharge']?.toString() ?? 'Quote requested'),
            style: const TextStyle(fontWeight: FontWeight.w800, color: kEmerald),
          ),
          if (resched != null && resched['status'] == 'pending') ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(color: const Color(0xFFFEF3C7), borderRadius: BorderRadius.circular(10)),
              child: Row(
                children: [
                  Expanded(child: Text('Reschedule to ${resched['requestedDate']} ${resched['requestedTime'] ?? ''}', style: const TextStyle(fontSize: 12))),
                  TextButton(onPressed: () => _jobAction(id, () => AryProviderApi.decideReschedule(id, 'approved'), 'Reschedule approved'), child: const Text('Approve')),
                  TextButton(onPressed: () => _jobAction(id, () => AryProviderApi.decideReschedule(id, 'rejected'), 'Reschedule declined'), child: const Text('Decline')),
                ],
              ),
            ),
          ],
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              if (status == 'requested' || status == 'pending') ...[
                FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: kEmerald),
                  onPressed: _busyJobIds.contains(id) ? null : () => _jobAction(id, () => AryProviderApi.acceptJob(id), 'Booking accepted', optimisticStatus: 'accepted'),
                  child: const Text('Accept'),
                ),
                OutlinedButton(
                  onPressed: _busyJobIds.contains(id) ? null : () => _jobAction(id, () => AryProviderApi.declineJob(id), 'Booking declined', optimisticStatus: 'rejected'),
                  child: const Text('Decline'),
                ),
              ],
              if (status == 'requested' || status == 'accepted')
                OutlinedButton.icon(
                  onPressed: _busyJobIds.contains(id) ? null : () => _openQuoteSheet(j),
                  icon: const Icon(Icons.request_quote_outlined, size: 16),
                  label: const Text('Quote'),
                ),
              if (status == 'accepted')
                FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: const Color(0xFF0369A1)),
                  onPressed: _busyJobIds.contains(id) ? null : () => _jobAction(id, () => AryProviderApi.startJob(id), 'Job started', optimisticStatus: 'in_progress'),
                  child: const Text('Start Job'),
                ),
              if (status == 'in_progress' || status == 'accepted')
                FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: const Color(0xFF15803D)),
                  onPressed: _busyJobIds.contains(id) ? null : () => _jobAction(id, () => AryProviderApi.completeJob(id), 'Job completed', optimisticStatus: 'completed'),
                  child: const Text('Complete'),
                ),
              if (amount > 0 && j['paymentStatus'] != 'cash_collected' && ['accepted', 'in_progress', 'completed'].contains(status))
                OutlinedButton.icon(
                  onPressed: _busyJobIds.contains(id) ? null : () => _jobAction(id, () => AryProviderApi.recordBookingCashPayment(id, amount), 'Cash payment recorded', markCash: true),
                  icon: const Icon(Icons.payments_outlined, size: 16),
                  label: const Text('Cash Received'),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

const List<String> kSriLanka25Districts = [
  'Ampara', 'Anuradhapura', 'Badulla', 'Batticaloa', 'Colombo',
  'Galle', 'Gampaha', 'Hambantota', 'Jaffna', 'Kalutara',
  'Kandy', 'Kegalle', 'Kilinochchi', 'Kurunegala', 'Mannar',
  'Matale', 'Matara', 'Monaragala', 'Mullaitivu', 'Nuwara Eliya',
  'Polonnaruwa', 'Puttalam', 'Ratnapura', 'Trincomalee', 'Vavuniya',
];

class _DistrictCityField extends StatefulWidget {
  final TextEditingController controller;
  final String labelText;
  const _DistrictCityField({required this.controller, required this.labelText});

  @override
  State<_DistrictCityField> createState() => _DistrictCityFieldState();
}

class _DistrictCityFieldState extends State<_DistrictCityField> {
  final FocusNode _focus = FocusNode();
  bool _open = false;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() {
      if (mounted) setState(() => _open = _focus.hasFocus);
    });
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final q = widget.controller.text.trim().toLowerCase();
    final matches = q.isEmpty
        ? kSriLanka25Districts
        : kSriLanka25Districts.where((d) => d.toLowerCase().contains(q)).toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        TextField(
          controller: widget.controller,
          focusNode: _focus,
          onChanged: (_) => setState(() => _open = true),
          decoration: InputDecoration(
            labelText: widget.labelText,
            border: const OutlineInputBorder(),
            suffixIcon: IconButton(
              icon: Icon(_open ? Icons.keyboard_arrow_up : Icons.keyboard_arrow_down),
              onPressed: () {
                if (_open) {
                  _focus.unfocus();
                  setState(() => _open = false);
                } else {
                  _focus.requestFocus();
                  setState(() => _open = true);
                }
              },
            ),
          ),
        ),
        if (_open && matches.isNotEmpty)
          Container(
            margin: const EdgeInsets.only(top: 4),
            constraints: const BoxConstraints(maxHeight: 168),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xFFCBD5E1)),
              boxShadow: const [BoxShadow(color: Colors.black12, blurRadius: 6)],
            ),
            child: ListView.separated(
              shrinkWrap: true,
              padding: EdgeInsets.zero,
              itemCount: matches.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (_, i) {
                final district = matches[i];
                return ListTile(
                  dense: true,
                  leading: const Icon(Icons.location_city, size: 18, color: kEmerald),
                  title: Text(district, style: const TextStyle(fontWeight: FontWeight.w600)),
                  onTap: () {
                    widget.controller.text = district;
                    widget.controller.selection = TextSelection.collapsed(offset: district.length);
                    _focus.unfocus();
                    setState(() => _open = false);
                  },
                );
              },
            ),
          ),
      ],
    );
  }
}
