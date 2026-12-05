import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'screens/ride_screen.dart';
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

class _CustomerShellState extends State<CustomerShell> {
  int _tabIndex = 0;
  String? _destLabel;
  LatLng? _destCoords;

  void _openRides({SriLankaPlace? preset}) {
    setState(() {
      _destLabel = preset?.name;
      _destCoords = preset != null ? LatLng(preset.lat, preset.lng) : null;
      _tabIndex = 1;
    });
  }

  Future<void> _showLoginDialog() async {
    final identCtrl = TextEditingController();
    final passCtrl = TextEditingController();
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (ctx) {
        return Padding(
          padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Sign in to ARY Services', style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
              const SizedBox(height: 12),
              TextField(controller: identCtrl, decoration: const InputDecoration(labelText: 'Phone (+94) or Email', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: passCtrl, obscureText: true, decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder())),
              const SizedBox(height: 14),
              ElevatedButton(
                style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF174D3D), foregroundColor: Colors.white, minimumSize: const Size.fromHeight(48)),
                onPressed: () async {
                  try {
                    await AryCustomerApi.login(identCtrl.text, passCtrl.text);
                    if (ctx.mounted) Navigator.pop(ctx);
                    if (mounted) setState(() {});
                  } catch (e) {
                    if (ctx.mounted) {
                      ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(e.toString())));
                    }
                  }
                },
                child: const Text('Sign In', style: TextStyle(fontWeight: FontWeight.w800)),
              ),
            ],
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final isSignedIn = AryCustomerApi.token != null && AryCustomerApi.token!.isNotEmpty;
    return Scaffold(
      body: IndexedStack(
        index: _tabIndex,
        children: [
          _buildHomeTab(isSignedIn),
          RideScreen(
            key: ValueKey('${_destLabel ?? 'none'}_${_destCoords?.latitude ?? 0}'),
            onRequireLogin: _showLoginDialog,
            initialDestinationLabel: _destLabel,
            initialDestinationCoords: _destCoords,
          ),
          _buildActivityTab(isSignedIn),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (idx) => setState(() => _tabIndex = idx),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Home'),
          NavigationDestination(icon: Icon(Icons.directions_car_outlined), selectedIcon: Icon(Icons.directions_car), label: 'Rides'),
          NavigationDestination(icon: Icon(Icons.receipt_long_outlined), selectedIcon: Icon(Icons.receipt_long), label: 'Activity'),
        ],
      ),
    );
  }

  Widget _buildHomeTab(bool isSignedIn) {
    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('ARY Services', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: Color(0xFF174D3D))),
              isSignedIn
                  ? ActionChip(
                      avatar: const Icon(Icons.verified_user, size: 16, color: Color(0xFF15803D)),
                      label: Text((AryCustomerApi.currentUser?['fullName'] ?? 'Customer').toString()),
                      onPressed: () async {
                        await AryCustomerApi.clearSession();
                        setState(() {});
                      },
                    )
                  : ElevatedButton(
                      style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF174D3D), foregroundColor: Colors.white),
                      onPressed: _showLoginDialog,
                      child: const Text('Sign In'),
                    ),
            ],
          ),
          const SizedBox(height: 16),
          InkWell(
            onTap: () => _openRides(),
            borderRadius: BorderRadius.circular(99),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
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
                  const Expanded(child: Text('Where to?', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800))),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    decoration: BoxDecoration(color: const Color(0xFF15803D), borderRadius: BorderRadius.circular(99)),
                    child: const Text('🛺 Book Ride', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 12)),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 18),
          GridView.count(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            crossAxisCount: 4,
            crossAxisSpacing: 8,
            mainAxisSpacing: 8,
            childAspectRatio: 0.9,
            children: [
              _serviceTile('🛺', 'Rides', 'Tuk · Bike · Car', () => _openRides()),
              _serviceTile('📦', 'Courier', 'Parcel express', () => _openRides()),
              _serviceTile('🍔', 'Food', 'Delivery', () => _openRides()),
              _serviceTile('🛒', 'Mart', 'Fresh groceries', () => _openRides()),
            ],
          ),
          const SizedBox(height: 18),
          const Text('Quick Sri Lanka Destinations', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          ...kSriLankaQuickPlaces.map(
            (p) => Card(
              elevation: 0,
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

  Widget _buildActivityTab(bool isSignedIn) {
    if (!isSignedIn) {
      return Center(
        child: ElevatedButton(onPressed: _showLoginDialog, child: const Text('Sign In to View Trips')),
      );
    }
    return FutureBuilder<List<dynamic>>(
      future: AryCustomerApi.fetchMyJobs(),
      builder: (context, snap) {
        final items = snap.data ?? [];
        if (snap.connectionState == ConnectionState.waiting) return const Center(child: CircularProgressIndicator());
        if (items.isEmpty) return const Center(child: Text('No mobility trips yet.'));
        return ListView.builder(
          padding: const EdgeInsets.all(16),
          itemCount: items.length,
          itemBuilder: (_, i) {
            final job = items[i] as Map<String, dynamic>;
            return Card(
              child: ListTile(
                title: Text('${job['pickupAddress'] ?? ''} → ${job['destinationAddress'] ?? ''}', maxLines: 2),
                subtitle: Text('Status: ${job['status']} · LKR ${job['cashAmount'] ?? job['estimatedFareLkr'] ?? ''}'),
              ),
            );
          },
        );
      },
    );
  }
}
