import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:latlong2/latlong.dart';
import 'screens/mart_screen.dart';
import 'screens/ride_screen.dart';
import 'screens/services_screen.dart';
import 'services/ary_api.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await AryCustomerApi.restoreSession();
  runApp(const AryCustomerApp());
}

class AryCustomerApp extends StatelessWidget {
  const AryCustomerApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ARY Services',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF174D3D),
          primary: const Color(0xFF174D3D),
        ),
        scaffoldBackgroundColor: const Color(0xFFFBFAF7),
      ),
      home: const CustomerShell(),
    );
  }
}

class CustomerShell extends StatefulWidget {
  const CustomerShell({super.key});

  @override
  State<CustomerShell> createState() => _CustomerShellState();
}

class _CustomerShellState extends State<CustomerShell> with WidgetsBindingObserver {
  final GlobalKey<RideScreenState> _rideKey = GlobalKey<RideScreenState>();
  final List<int> _tabHistory = [];
  DateTime? _lastBackAt;

  int _tabIndex = 0;
  String? _destLabel;
  LatLng? _destCoords;
  String _rideServiceType = 'ride';
  String _servicesCategory = 'all';
  String _servicesQuery = '';
  int _activitySection = 0; // 0: Services, 1: Rides, 2: Mart

  List<dynamic> _featuredProviders = List<dynamic>.from(AryCustomerApi.cachedProviders);
  bool _loadingProviders = AryCustomerApi.cachedProviders.isEmpty;
  bool _providersSyncing = false;
  List<dynamic> _myBookings = List<dynamic>.from(AryCustomerApi.cachedMyBookings);
  List<dynamic> _myMobilityJobs = List<dynamic>.from(AryCustomerApi.cachedMyJobs);
  List<dynamic> _myGroceryOrders = List<dynamic>.from(AryCustomerApi.cachedMyGroceryOrders);
  bool _activityLoading = false;
  bool _activityLoadedOnce = AryCustomerApi.cachedMyBookings.isNotEmpty ||
      AryCustomerApi.cachedMyJobs.isNotEmpty ||
      AryCustomerApi.cachedMyGroceryOrders.isNotEmpty;
  bool _activitySyncing = false;
  bool _foreground = true;
  Timer? _liveTimer;
  final TextEditingController _homeSearchCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadFeaturedProviders(silent: AryCustomerApi.cachedProviders.isNotEmpty);
    unawaited(AryCustomerApi.fetchGroceryProducts().catchError((_) => <dynamic>[]));
    if (AryCustomerApi.token != null && AryCustomerApi.token!.isNotEmpty) {
      _refreshActivity(silent: _activityLoadedOnce);
    }
    _liveTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (!mounted || !_foreground) return;
      if (_tabIndex == 0) {
        _loadFeaturedProviders(silent: true);
      } else if (_tabIndex == 4 && AryCustomerApi.token != null && AryCustomerApi.token!.isNotEmpty) {
        _refreshActivity(silent: true);
      }
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && mounted) {
      if (_tabIndex == 0) {
        _loadFeaturedProviders(silent: true);
      } else if (_tabIndex == 4) {
        _refreshActivity(silent: _activityLoadedOnce);
      }
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _liveTimer?.cancel();
    _homeSearchCtrl.dispose();
    super.dispose();
  }

  void _switchTab(int nextTab) {
    if (nextTab == _tabIndex) {
      if (nextTab == 0) _loadFeaturedProviders(silent: true);
      if (nextTab == 4) _refreshActivity(silent: _activityLoadedOnce);
      return;
    }
    _tabHistory.add(_tabIndex);
    setState(() => _tabIndex = nextTab);
    if (nextTab == 0) {
      _loadFeaturedProviders(silent: true);
    } else if (nextTab == 4) {
      _refreshActivity(silent: _activityLoadedOnce);
    }
  }

  Future<void> _loadFeaturedProviders({bool silent = false}) async {
    if (silent && _providersSyncing) return;
    _providersSyncing = true;
    if (!silent) setState(() => _loadingProviders = true);
    try {
      final list = await AryCustomerApi.fetchProviders();
      if (mounted) setState(() => _featuredProviders = list);
    } catch (_) {
    } finally {
      _providersSyncing = false;
      if (mounted && !silent) setState(() => _loadingProviders = false);
    }
  }

  Future<void> _refreshActivity({bool silent = false}) async {
    if (AryCustomerApi.token == null || AryCustomerApi.token!.isEmpty) return;
    if (silent && _activitySyncing) return;
    _activitySyncing = true;
    if (!silent && !_activityLoadedOnce) setState(() => _activityLoading = true);
    try {
      final res = await Future.wait([
        AryCustomerApi.fetchMyBookings().catchError((_) => _myBookings),
        AryCustomerApi.fetchMyJobs().catchError((_) => _myMobilityJobs),
        AryCustomerApi.fetchMyGroceryOrders().catchError((_) => _myGroceryOrders),
      ]);
      if (mounted) {
        setState(() {
          _myBookings = res[0];
          _myMobilityJobs = res[1];
          _myGroceryOrders = res[2];
          _activityLoadedOnce = true;
        });
      }
    } finally {
      _activitySyncing = false;
      if (mounted && !silent) setState(() => _activityLoading = false);
    }
  }

  void _openRides({SriLankaPlace? preset, String serviceType = 'ride'}) {
    if (_tabIndex != 2) _tabHistory.add(_tabIndex);
    setState(() {
      _destLabel = preset?.name;
      _destCoords = preset != null ? LatLng(preset.lat, preset.lng) : null;
      _rideServiceType = serviceType;
      _tabIndex = 2;
    });
  }

  void _openServices({String category = 'all', String query = ''}) {
    if (_tabIndex != 1) _tabHistory.add(_tabIndex);
    setState(() {
      _servicesCategory = category;
      _servicesQuery = query;
      _tabIndex = 1;
    });
  }

  void _handleSystemBack() {
    if (_tabIndex == 2 && (_rideKey.currentState?.handleBack() ?? false)) {
      return;
    }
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
      const SnackBar(
        content: Text('Press back again to exit ARY Services'),
        duration: Duration(seconds: 2),
      ),
    );
  }

  Future<void> _showLoginDialog() async {
    bool isRegister = false;
    bool submitting = false;
    String? formError;
    final identCtrl = TextEditingController();
    final passCtrl = TextEditingController();
    final nameCtrl = TextEditingController();
    final phoneCtrl = TextEditingController();
    final emailCtrl = TextEditingController();
    final locationCtrl = TextEditingController();

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) {
          return Padding(
            padding: EdgeInsets.fromLTRB(20, 16, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 40,
                      height: 4,
                      margin: const EdgeInsets.only(bottom: 14),
                      decoration: BoxDecoration(color: Colors.grey.shade300, borderRadius: BorderRadius.circular(99)),
                    ),
                  ),
                  Text(
                    isRegister ? 'Create ARY Customer Account' : 'Sign in to ARY Services',
                    style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w900),
                  ),
                  const SizedBox(height: 12),
                  SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment(value: false, label: Text('Sign In')),
                      ButtonSegment(value: true, label: Text('Create Account')),
                    ],
                    selected: {isRegister},
                    onSelectionChanged: submitting
                        ? null
                        : (sel) => setSheetState(() {
                              isRegister = sel.first;
                              formError = null;
                            }),
                  ),
                  if (formError != null) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEF2F2),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: const Color(0xFFFECACA)),
                      ),
                      child: Text(
                        formError!,
                        style: const TextStyle(color: Color(0xFFB91C1C), fontSize: 12.5, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                  const SizedBox(height: 12),
                  if (!isRegister) ...[
                    TextField(
                      controller: identCtrl,
                      decoration: const InputDecoration(labelText: 'Phone (+94 / 07X) or Email', border: OutlineInputBorder()),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      controller: passCtrl,
                      obscureText: true,
                      decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder()),
                    ),
                  ] else ...[
                    TextField(
                      controller: nameCtrl,
                      decoration: const InputDecoration(labelText: 'Full Name', border: OutlineInputBorder()),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      controller: phoneCtrl,
                      keyboardType: TextInputType.phone,
                      decoration: const InputDecoration(labelText: 'Mobile Number (e.g. 0771234567)', border: OutlineInputBorder()),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      controller: emailCtrl,
                      keyboardType: TextInputType.emailAddress,
                      decoration: const InputDecoration(labelText: 'Email (Optional)', border: OutlineInputBorder()),
                    ),
                    const SizedBox(height: 10),
                    _DistrictCityField(
                      controller: locationCtrl,
                      labelText: 'City / District (25 Sri Lanka Districts)',
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      controller: passCtrl,
                      obscureText: true,
                      decoration: const InputDecoration(labelText: 'Password (min 6 chars)', border: OutlineInputBorder()),
                    ),
                  ],
                  const SizedBox(height: 14),
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF174D3D),
                      foregroundColor: Colors.white,
                      minimumSize: const Size.fromHeight(48),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                    ),
                    onPressed: submitting
                        ? null
                        : () async {
                            setSheetState(() {
                              submitting = true;
                              formError = null;
                            });
                            try {
                              if (isRegister) {
                                await AryCustomerApi.registerCustomer(
                                  fullName: nameCtrl.text,
                                  phone: phoneCtrl.text,
                                  email: emailCtrl.text,
                                  location: locationCtrl.text,
                                  password: passCtrl.text,
                                );
                              } else {
                                await AryCustomerApi.login(identCtrl.text, passCtrl.text);
                              }
                              if (ctx.mounted) Navigator.pop(ctx);
                              if (mounted) {
                                setState(() {});
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text(isRegister ? 'Account created and signed in!' : 'Signed in successfully!')),
                                );
                              }
                            } catch (e) {
                              if (ctx.mounted) {
                                setSheetState(() => formError = e.toString().replaceFirst('Exception: ', ''));
                              }
                            } finally {
                              if (ctx.mounted) setSheetState(() => submitting = false);
                            }
                          },
                    child: submitting
                        ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                        : Text(isRegister ? 'Create Account' : 'Sign In', style: const TextStyle(fontWeight: FontWeight.w800)),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isSignedIn = AryCustomerApi.token != null && AryCustomerApi.token!.isNotEmpty;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _handleSystemBack();
      },
      child: Scaffold(
        body: IndexedStack(
          index: _tabIndex,
          children: [
            _buildHomeTab(isSignedIn),
            ServicesScreen(
              initialCategory: _servicesCategory,
              initialQuery: _servicesQuery,
              isActive: _tabIndex == 1,
              onRequireLogin: _showLoginDialog,
              onBookingCreated: () {
                _tabHistory.add(_tabIndex);
                setState(() {
                  _activitySection = 0;
                  _tabIndex = 4;
                });
                _refreshActivity(silent: _activityLoadedOnce);
              },
            ),
            RideScreen(
              key: _rideKey,
              isActive: _tabIndex == 2,
              onRequireLogin: _showLoginDialog,
              initialDestinationLabel: _destLabel,
              initialDestinationCoords: _destCoords,
              initialServiceType: _rideServiceType,
            ),
            MartScreen(
              isActive: _tabIndex == 3,
              onRequireLogin: _showLoginDialog,
              onOrderPlaced: () {
                _tabHistory.add(_tabIndex);
                setState(() {
                  _activitySection = 2;
                  _tabIndex = 4;
                });
                _refreshActivity(silent: _activityLoadedOnce);
              },
            ),
            _buildActivityTab(isSignedIn),
          ],
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: _tabIndex,
          onDestinationSelected: _switchTab,
          destinations: const [
            NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Home'),
            NavigationDestination(icon: Icon(Icons.handyman_outlined), selectedIcon: Icon(Icons.handyman), label: 'Services'),
            NavigationDestination(icon: Icon(Icons.directions_car_outlined), selectedIcon: Icon(Icons.directions_car), label: 'Rides'),
            NavigationDestination(icon: Icon(Icons.shopping_bag_outlined), selectedIcon: Icon(Icons.shopping_bag), label: 'Mart'),
            NavigationDestination(icon: Icon(Icons.receipt_long_outlined), selectedIcon: Icon(Icons.receipt_long), label: 'Activity'),
          ],
        ),
      ),
    );
  }

  Future<void> _showAccountSheet() async {
    final u = AryCustomerApi.currentUser ?? {};
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text((u['fullName'] ?? 'Customer').toString(), style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Text('Mobile: ${u['phone'] ?? '—'}', style: const TextStyle(color: Colors.black54)),
            if ((u['email'] ?? '').toString().isNotEmpty)
              Text('Email: ${u['email']}', style: const TextStyle(color: Colors.black54)),
            if ((u['location'] ?? '').toString().isNotEmpty)
              Text('City: ${u['location']}', style: const TextStyle(color: Colors.black54)),
            const SizedBox(height: 16),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(foregroundColor: const Color(0xFFB91C1C), padding: const EdgeInsets.symmetric(vertical: 13)),
              onPressed: () async {
                Navigator.pop(ctx);
                await AryCustomerApi.clearSession();
                if (mounted) setState(() {});
              },
              icon: const Icon(Icons.logout),
              label: const Text('Sign Out'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildHomeTab(bool isSignedIn) {
    return SafeArea(
      child: RefreshIndicator(
        onRefresh: _loadFeaturedProviders,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Row(
              children: [
                const Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('ARY Services', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: Color(0xFF174D3D))),
                      Text(
                        'Verified Sri Lankan Pros · Rides · Mart',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 11.5, color: Colors.black54, fontWeight: FontWeight.w600),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                if (isSignedIn)
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 165),
                    child: ActionChip(
                      avatar: const Icon(Icons.verified_user, size: 16, color: Color(0xFF15803D)),
                      label: Text(
                        (AryCustomerApi.currentUser?['fullName'] ?? 'Customer').toString(),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                      onPressed: _showAccountSheet,
                    ),
                  )
                else
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF174D3D), foregroundColor: Colors.white),
                    onPressed: _showLoginDialog,
                    child: const Text('Sign In'),
                  ),
              ],
            ),
            const SizedBox(height: 14),
            // Super-app Ride Where-to Pill
            InkWell(
              onTap: () => _openRides(),
              borderRadius: BorderRadius.circular(99),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(99),
                  border: Border.all(color: const Color(0xFFE2E8F0)),
                  boxShadow: const [BoxShadow(color: Colors.black12, blurRadius: 8)],
                ),
                child: Row(
                  children: [
                    const Icon(Icons.search, color: Color(0xFF174D3D)),
                    const SizedBox(width: 10),
                    const Expanded(child: Text('Where to? Book Tuk, Bike or Car', style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700))),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: BoxDecoration(color: const Color(0xFF15803D), borderRadius: BorderRadius.circular(99)),
                      child: const Text('🛺 Ride', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 12)),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),
            // 4 Core Super-App Tiles
            GridView.count(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              crossAxisCount: 4,
              crossAxisSpacing: 8,
              mainAxisSpacing: 8,
              childAspectRatio: 0.9,
              children: [
                _serviceTile('🔧', 'Services', 'Home & Care', () => _openServices(category: 'all')),
                _serviceTile('🛺', 'Rides', 'Tuk · Bike · Car', () => _openRides()),
                _serviceTile('📦', 'Courier', 'Parcel Delivery', () => _openRides(serviceType: 'parcel_delivery')),
                _serviceTile('🛒', 'Mart', 'Food & Grocery', () => _switchTab(3)),
              ],
            ),
            const SizedBox(height: 10),
            InkWell(
              onTap: () => _openServices(category: 'food-shops'),
              borderRadius: BorderRadius.circular(14),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                decoration: BoxDecoration(
                  color: const Color(0xFFFFF7ED),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: const Color(0xFFFED7AA)),
                ),
                child: const Row(
                  children: [
                    Text('🍔', style: TextStyle(fontSize: 20)),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'Food Shops & Catering · Browse local restaurants',
                        style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: Color(0xFF9A3412)),
                      ),
                    ),
                    Icon(Icons.arrow_forward_ios, size: 13, color: Color(0xFF9A3412)),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 18),
            // Core Home Services Categories Section
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text('Home & Local Services', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
                TextButton(onPressed: () => _openServices(category: 'all'), child: const Text('See All')),
              ],
            ),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _homeSearchCtrl,
                    onSubmitted: (val) => _openServices(category: 'all', query: val),
                    decoration: InputDecoration(
                      isDense: true,
                      prefixIcon: const Icon(Icons.search),
                      hintText: 'Search electrician, plumber, AC, salon...',
                      filled: true,
                      fillColor: Colors.white,
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                ElevatedButton(
                  style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF174D3D), foregroundColor: Colors.white, minimumSize: const Size(56, 46)),
                  onPressed: () => _openServices(category: 'all', query: _homeSearchCtrl.text),
                  child: const Text('Find'),
                ),
              ],
            ),
            const SizedBox(height: 12),
            GridView.count(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              crossAxisCount: 4,
              crossAxisSpacing: 8,
              mainAxisSpacing: 8,
              childAspectRatio: 0.88,
              children: [
                _categoryTile(Icons.bolt_rounded, 'Electrician', 'Wiring & Fans', const Color(0xFFD97706), () => _openServices(category: 'electrical-repair')),
                _categoryTile(Icons.water_drop_rounded, 'Plumbing', 'Pipes & Taps', const Color(0xFF0284C7), () => _openServices(category: 'plumbing')),
                _categoryTile(Icons.cleaning_services_rounded, 'AC & Repair', 'Cleaning & Fix', const Color(0xFF7C3AED), () => _openServices(category: 'other-services')),
                _categoryTile(Icons.spa_rounded, 'Beauty', 'Salon & Care', const Color(0xFFDB2777), () => _openServices(category: 'beauty-personal-care')),
              ],
            ),
            const SizedBox(height: 18),
            // Verified Providers Near You
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text('Verified Pros Near You', style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w900)),
                TextButton(onPressed: _loadFeaturedProviders, child: const Text('Refresh')),
              ],
            ),
            if (_loadingProviders)
              const Padding(padding: EdgeInsets.all(20), child: Center(child: CircularProgressIndicator()))
            else if (_featuredProviders.isEmpty)
              Card(
                elevation: 0,
                child: ListTile(
                  title: const Text('Explore all service technicians'),
                  subtitle: const Text('Tap Services tab to browse categories'),
                  trailing: const Icon(Icons.arrow_forward_ios, size: 14),
                  onTap: () => _openServices(),
                ),
              )
            else
              ..._featuredProviders.take(4).whereType<Map>().map((raw) {
                final p = Map<String, dynamic>.from(raw);
                return Card(
                  elevation: 0,
                  color: Colors.white,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: Color(0xFFE2E8F0))),
                  child: ListTile(
                    leading: CircleAvatar(
                      backgroundColor: const Color(0xFFD9EBE1),
                      child: Text(
                        (p['fullName'] ?? 'P').toString().substring(0, 1).toUpperCase(),
                        style: const TextStyle(color: Color(0xFF174D3D), fontWeight: FontWeight.w900),
                      ),
                    ),
                    title: Row(
                      children: [
                        Flexible(child: Text((p['fullName'] ?? 'Partner').toString(), style: const TextStyle(fontWeight: FontWeight.w800), overflow: TextOverflow.ellipsis)),
                        const SizedBox(width: 4),
                        const Icon(Icons.verified, size: 15, color: Color(0xFF15803D)),
                      ],
                    ),
                    subtitle: Text('${p['categoryName'] ?? 'Services'} · ${p['location'] ?? 'Sri Lanka'}'),
                    trailing: Text(
                      (p['baseCharge'] ?? 'Book').toString(),
                      style: const TextStyle(color: Color(0xFF174D3D), fontWeight: FontWeight.w900, fontSize: 12),
                    ),
                    onTap: () => _openServices(category: (p['category'] ?? 'all').toString()),
                  ),
                );
              }),
            const SizedBox(height: 18),
            const Text('Quick Sri Lanka Ride Destinations', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            ...kSriLankaQuickPlaces.take(3).map(
              (p) => Card(
                elevation: 0,
                color: Colors.white,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: Color(0xFFE2E8F0))),
                child: ListTile(
                  leading: const Icon(Icons.place, color: Color(0xFF15803D)),
                  title: Text(p.name, style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text(p.subtitle),
                  trailing: const Icon(Icons.arrow_forward_ios, size: 14),
                  onTap: () => _openRides(preset: p),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _serviceTile(String emoji, String title, String sub, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(16),
      child: Container(
        padding: const EdgeInsets.all(6),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: const Color(0xFFE2E8F0)),
        ),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(emoji, style: const TextStyle(fontSize: 24)),
            const SizedBox(height: 4),
            Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 12)),
            Text(sub, style: const TextStyle(fontSize: 9.5, color: Colors.black54), textAlign: TextAlign.center, maxLines: 1, overflow: TextOverflow.ellipsis),
          ],
        ),
      ),
    );
  }

  Widget _categoryTile(IconData icon, String title, String sub, Color tint, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(16),
      child: Container(
        padding: const EdgeInsets.all(6),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: const Color(0xFFE2E8F0)),
        ),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(color: tint.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(12)),
              child: Icon(icon, color: tint, size: 22),
            ),
            const SizedBox(height: 5),
            Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 11.5), maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(sub, style: const TextStyle(fontSize: 9.5, color: Colors.black54), textAlign: TextAlign.center, maxLines: 1, overflow: TextOverflow.ellipsis),
          ],
        ),
      ),
    );
  }

  Widget _buildActivityTab(bool isSignedIn) {
    if (!isSignedIn) {
      return Center(
        child: ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF174D3D), foregroundColor: Colors.white),
          onPressed: _showLoginDialog,
          child: const Text('Sign In to View Bookings & Trips'),
        ),
      );
    }

    return SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('My Bookings & Orders', style: TextStyle(fontSize: 21, fontWeight: FontWeight.w900, color: Color(0xFF174D3D))),
                const SizedBox(height: 10),
                SegmentedButton<int>(
                  segments: const [
                    ButtonSegment(value: 0, label: Text('Services')),
                    ButtonSegment(value: 1, label: Text('Rides')),
                    ButtonSegment(value: 2, label: Text('Mart')),
                  ],
                  selected: {_activitySection},
                  onSelectionChanged: (sel) => setState(() => _activitySection = sel.first),
                ),
              ],
            ),
          ),
          Expanded(
            child: _activitySection == 0
                ? _buildServiceBookingsList()
                : _activitySection == 1
                    ? _buildRidesHistoryList()
                    : _buildGroceryOrdersList(),
          ),
        ],
      ),
    );
  }

  Widget _buildServiceBookingsList() {
    if (_activityLoading && !_activityLoadedOnce) {
      return const Center(child: CircularProgressIndicator());
    }
    final bookings = _myBookings
        .where((b) => b is Map && !const {'cancelled', 'rejected'}.contains(b['status']))
        .toList();
    return RefreshIndicator(
      onRefresh: () => _refreshActivity(silent: false),
      child: bookings.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: const [
                SizedBox(height: 120),
                Center(child: Text('No home service bookings yet.')),
              ],
            )
          : ListView.builder(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.all(16),
              itemCount: bookings.length,
              itemBuilder: (_, i) {
                final b = Map<String, dynamic>.from(bookings[i] as Map);
                final status = (b['status'] ?? 'requested').toString();
                return Card(
                  color: Colors.white,
                  elevation: 0,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: Color(0xFFE2E8F0))),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text((b['serviceName'] ?? b['categoryName'] ?? 'Service Booking').toString(), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
                            Chip(label: Text(status.replaceAll('_', ' ').toUpperCase(), style: const TextStyle(fontSize: 10, fontWeight: FontWeight.w800))),
                          ],
                        ),
                        Text('Pro: ${b['providerName'] ?? 'Provider'} · ${b['bookingDate'] ?? ''} ${b['bookingTime'] ?? ''}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                        const SizedBox(height: 4),
                        Text((b['problemDescription'] ?? '').toString(), maxLines: 2, overflow: TextOverflow.ellipsis),
                        if (status == 'requested')
                          Align(
                            alignment: Alignment.centerRight,
                            child: TextButton(
                              onPressed: () async {
                                final messenger = ScaffoldMessenger.of(context);
                                final bid = b['id'].toString();
                                final prev = List<dynamic>.from(_myBookings);
                                setState(() {
                                  _myBookings = _myBookings.where((item) => item is Map && item['id']?.toString() != bid).toList();
                                });
                                try {
                                  await AryCustomerApi.cancelBooking(bid);
                                  unawaited(_refreshActivity(silent: true));
                                  if (mounted) {
                                    messenger.showSnackBar(
                                      const SnackBar(content: Text('Booking request cancelled.')),
                                    );
                                  }
                                } catch (e) {
                                  if (mounted) setState(() => _myBookings = prev);
                                  messenger.showSnackBar(
                                    SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                  );
                                }
                              },
                              child: const Text('Cancel Request', style: TextStyle(color: Colors.red)),
                            ),
                          ),
                      ],
                    ),
                  ),
                );
              },
            ),
    );
  }

  Widget _buildRidesHistoryList() {
    if (_activityLoading && !_activityLoadedOnce) {
      return const Center(child: CircularProgressIndicator());
    }
    final items = _myMobilityJobs
        .where((j) => j is Map && !const {'cancelled', 'failed_attempt', 'returned'}.contains(j['status']))
        .toList();
    return RefreshIndicator(
      onRefresh: () => _refreshActivity(silent: false),
      child: items.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: const [
                SizedBox(height: 120),
                Center(child: Text('No mobility trips yet.')),
              ],
            )
          : ListView.builder(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.all(16),
              itemCount: items.length,
              itemBuilder: (_, i) {
                final job = Map<String, dynamic>.from(items[i] as Map);
                final status = (job['status'] ?? '').toString();
                final canCancel = const {'requested', 'broadcasted', 'assigned', 'accepted', 'arrived', 'arrived_pickup'}.contains(status);
                return Card(
                  color: Colors.white,
                  elevation: 0,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: Color(0xFFE2E8F0))),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('${job['pickupAddress'] ?? ''} → ${job['destinationAddress'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                        const SizedBox(height: 4),
                        Text('Status: $status · LKR ${job['cashAmount'] ?? job['estimatedFareLkr'] ?? ''}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                        if (canCancel)
                          Align(
                            alignment: Alignment.centerRight,
                            child: TextButton(
                              onPressed: () async {
                                final messenger = ScaffoldMessenger.of(context);
                                final ok = await showDialog<bool>(
                                  context: context,
                                  builder: (ctx) => AlertDialog(
                                    title: const Text('Cancel Trip?'),
                                    content: const Text('Cancel this trip request before pickup?'),
                                    actions: [
                                      TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep')),
                                      FilledButton(
                                        style: FilledButton.styleFrom(backgroundColor: Colors.redAccent),
                                        onPressed: () => Navigator.pop(ctx, true),
                                        child: const Text('Cancel Trip'),
                                      ),
                                    ],
                                  ),
                                );
                                if (ok != true) return;
                                final jid = job['id'].toString();
                                final prev = List<dynamic>.from(_myMobilityJobs);
                                setState(() {
                                  _myMobilityJobs = _myMobilityJobs.where((item) => item is Map && item['id']?.toString() != jid).toList();
                                });
                                try {
                                  await AryCustomerApi.cancelJob(jid, reason: 'Cancelled from Activity tab');
                                  unawaited(_refreshActivity(silent: true));
                                  if (mounted) {
                                    messenger.showSnackBar(const SnackBar(content: Text('Trip cancelled.')));
                                  }
                                } catch (e) {
                                  if (mounted) setState(() => _myMobilityJobs = prev);
                                  messenger.showSnackBar(
                                    SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                  );
                                }
                              },
                              child: const Text('Cancel Trip', style: TextStyle(color: Colors.red)),
                            ),
                          ),
                      ],
                    ),
                  ),
                );
              },
            ),
    );
  }

  Widget _buildGroceryOrdersList() {
    if (_activityLoading && !_activityLoadedOnce) {
      return const Center(child: CircularProgressIndicator());
    }
    final orders = _myGroceryOrders
        .where((o) => o is Map && !const {'cancelled', 'rejected'}.contains(o['status']))
        .toList();
    return RefreshIndicator(
      onRefresh: () => _refreshActivity(silent: false),
      child: orders.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: const [
                SizedBox(height: 120),
                Center(child: Text('No Mart orders placed yet.')),
              ],
            )
          : ListView.builder(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.all(16),
              itemCount: orders.length,
              itemBuilder: (_, i) {
                final o = Map<String, dynamic>.from(orders[i] as Map);
                final oidRaw = (o['id'] ?? '').toString();
                final shortId = oidRaw.isNotEmpty ? oidRaw.split('-').last.toUpperCase() : '';
                final rawDeliveryStatus = (o['deliveryStatus'] ?? '').toString();
                final deliveryStatus = rawDeliveryStatus.replaceAll('_', ' ');
                final deliveryPin = o['deliveryPin']?.toString();
                final driverName = o['deliveryDriverName']?.toString();
                final items = (o['items'] as List<dynamic>?) ?? [];
                final itemSummary = items.whereType<Map>().map((it) => '${it['quantity'] ?? 1}x ${it['name'] ?? 'Item'}').join(', ');
                final num subtotalVal = (o['subtotal'] as num?) ?? (o['total'] as num?) ?? 0;
                final num feeVal = (o['deliveryFee'] as num?) ?? 0;
                final showFinishPin = deliveryPin != null &&
                    deliveryPin.isNotEmpty &&
                    !const {'delivered', 'cancelled', 'rejected'}.contains(o['status']) &&
                    rawDeliveryStatus != 'delivered';
                final canCancelOrder = !const {'delivered', 'cancelled', 'rejected'}.contains(o['status']) &&
                    !const {'picked_up', 'in_transit', 'delivered'}.contains(rawDeliveryStatus) &&
                    (driverName == null || driverName.isEmpty);
                return Card(
                  color: Colors.white,
                  elevation: 0,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: Color(0xFFE2E8F0))),
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Expanded(
                              child: Text(
                                '${o['providerName'] ?? 'Grocery Shop'} · LKR ${o['total']}',
                                style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                              ),
                            ),
                            if (shortId.isNotEmpty)
                              Text('#$shortId', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w800, color: Color(0xFF0F766E))),
                          ],
                        ),
                        if (itemSummary.isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Text(itemSummary, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: Color(0xFF0F172A))),
                        ],
                        if (feeVal > 0) ...[
                          const SizedBox(height: 3),
                          Text(
                            'Items LKR ${subtotalVal.toStringAsFixed(0)} + Rider Fee LKR ${feeVal.toStringAsFixed(0)} = Total LKR ${o['total']}',
                            style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: Color(0xFF15803D)),
                          ),
                        ],
                        const SizedBox(height: 4),
                        Text(
                          'Status: ${o['status']}${deliveryStatus.isNotEmpty ? ' · $deliveryStatus' : ''}${driverName != null && driverName.isNotEmpty ? ' · Rider: $driverName' : ''} · ${o['deliveryAddress'] ?? ''}',
                          style: const TextStyle(fontSize: 12.5, color: Colors.black54),
                        ),
                        if (showFinishPin) ...[
                          const SizedBox(height: 10),
                          Container(
                            width: double.infinity,
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                            decoration: BoxDecoration(
                              color: const Color(0xFFECFDF5),
                              borderRadius: BorderRadius.circular(10),
                              border: Border.all(color: const Color(0xFFA7F3D0)),
                            ),
                            child: Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                const Expanded(
                                  child: Text(
                                    'FINISH / DELIVERY PIN\nShare with rider when delivered',
                                    style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: Color(0xFF065F46)),
                                  ),
                                ),
                                Text(
                                  deliveryPin,
                                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900, letterSpacing: 2, color: Color(0xFF064E3B)),
                                ),
                              ],
                            ),
                          ),
                        ],
                        if (canCancelOrder)
                          Align(
                            alignment: Alignment.centerRight,
                            child: TextButton(
                              onPressed: () async {
                                final messenger = ScaffoldMessenger.of(context);
                                final oid = o['id'].toString();
                                final prev = List<dynamic>.from(_myGroceryOrders);
                                setState(() {
                                  _myGroceryOrders = _myGroceryOrders.where((item) => item is Map && item['id']?.toString() != oid).toList();
                                });
                                try {
                                  await AryCustomerApi.cancelGroceryOrder(oid);
                                  unawaited(_refreshActivity(silent: true));
                                  if (mounted) {
                                    messenger.showSnackBar(const SnackBar(content: Text('Mart order cancelled.')));
                                  }
                                } catch (e) {
                                  if (mounted) setState(() => _myGroceryOrders = prev);
                                  messenger.showSnackBar(
                                    SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                  );
                                }
                              },
                              child: const Text('Cancel Order', style: TextStyle(color: Colors.red)),
                            ),
                          ),
                      ],
                    ),
                  ),
                );
              },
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
                  leading: const Icon(Icons.location_city, size: 18, color: Color(0xFF174D3D)),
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
