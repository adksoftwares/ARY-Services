import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import '../services/admin_api.dart';

const kAdminSlate = Color(0xFF0F172A);
const kAdminRose = Color(0xFFE11D48);
const kAdminEmerald = Color(0xFF174D3D);

String formatLkr(dynamic value) {
  final n = value is num ? value : num.tryParse(value?.toString() ?? '') ?? 0;
  return 'LKR ${n.toStringAsFixed(n % 1 == 0 ? 0 : 2)}';
}

Widget adminStatusPill(String status) {
  final s = status.toLowerCase();
  Color bg = const Color(0xFFF1F5F9);
  Color fg = const Color(0xFF475569);
  if (['active', 'approved', 'verified', 'completed', 'paid', 'cash_collected', 'ready', 'delivered'].contains(s)) {
    bg = const Color(0xFFDCFCE7);
    fg = const Color(0xFF166534);
  } else if (['pending', 'requested', 'in_progress', 'in_transit', 'assigned', 'picking_up', 'quoted'].contains(s)) {
    bg = const Color(0xFFFEF3C7);
    fg = const Color(0xFF92400E);
  } else if (['rejected', 'suspended', 'cancelled', 'disputed', 'refunded'].contains(s)) {
    bg = const Color(0xFFFEE2E2);
    fg = const Color(0xFF991B1B);
  }
  return Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
    decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(20)),
    child: Text(
      status.replaceAll('_', ' ').toUpperCase(),
      style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w800, color: fg, letterSpacing: 0.3),
    ),
  );
}

// ── LIVE FLEET DISPATCH MAP TAB ──────────────────────────────────────────────
class AdminDispatchTab extends StatefulWidget {
  final bool isActive;
  const AdminDispatchTab({super.key, this.isActive = false});

  @override
  State<AdminDispatchTab> createState() => _AdminDispatchTabState();
}

class _AdminDispatchTabState extends State<AdminDispatchTab> with WidgetsBindingObserver {
  final MapController _mapCtrl = MapController();
  bool _loading = AryAdminApi.cachedDispatch.isEmpty;
  bool _syncing = false;
  bool _foreground = true;
  bool _autoPoll = true;
  Timer? _timer;
  List<dynamic> _drivers = List<dynamic>.from((AryAdminApi.cachedDispatch['drivers'] as List<dynamic>?) ?? []);
  List<dynamic> _activeJobs = List<dynamic>.from((AryAdminApi.cachedDispatch['activeJobs'] as List<dynamic>?) ?? []);
  Map<String, dynamic> _summary = Map<String, dynamic>.from((AryAdminApi.cachedDispatch['summary'] as Map?) ?? {});
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load(silent: !_loading);
    _timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (_autoPoll && _foreground && widget.isActive && mounted) _load(silent: true);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && widget.isActive) _load(silent: true);
  }

  @override
  void didUpdateWidget(covariant AdminDispatchTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive && !oldWidget.isActive) _load(silent: true);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool silent = false}) async {
    if (silent && _syncing) return;
    _syncing = true;
    if (!silent) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final snap = await AryAdminApi.fetchDispatch();
      if (!mounted) return;
      setState(() {
        _drivers = (snap['drivers'] as List<dynamic>?) ?? [];
        _activeJobs = (snap['activeJobs'] as List<dynamic>?) ?? [];
        _summary = Map<String, dynamic>.from((snap['summary'] as Map?) ?? {});
        _error = null;
      });
    } catch (e) {
      if (mounted && !silent) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      _syncing = false;
      if (mounted && !silent) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final driverMarkers = <Marker>[];
    LatLng center = const LatLng(6.9271, 79.8612);
    for (final d in _drivers) {
      if (d is! Map) continue;
      final lat = double.tryParse('${d['lat'] ?? ''}');
      final lng = double.tryParse('${d['lng'] ?? ''}');
      if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
      final pos = LatLng(lat, lng);
      center = pos;
      driverMarkers.add(
        Marker(
          point: pos,
          width: 44,
          height: 44,
          child: Tooltip(
            message: d['driverName']?.toString() ?? 'Driver',
            child: Container(
              decoration: BoxDecoration(
                color: kAdminEmerald,
                shape: BoxShape.circle,
                border: Border.all(color: Colors.white, width: 2.5),
                boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 6)],
              ),
              child: const Icon(Icons.two_wheeler, color: Colors.white, size: 20),
            ),
          ),
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            children: [
              Expanded(child: _chipStat('Online Drivers', '${_summary['onlineDrivers'] ?? _drivers.length}', kAdminEmerald)),
              const SizedBox(width: 8),
              Expanded(child: _chipStat('Assigned Trips', '${_summary['assignedJobs'] ?? _activeJobs.length}', const Color(0xFF0369A1))),
              const SizedBox(width: 8),
              Expanded(child: _chipStat('Unassigned', '${_summary['unassignedJobs'] ?? 0}', kAdminRose)),
            ],
          ),
          const SizedBox(height: 12),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('Live Fleet Radar', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              FilterChip(
                label: Text(_autoPoll ? 'Auto 10s ON' : 'Paused'),
                selected: _autoPoll,
                onSelected: (v) => setState(() => _autoPoll = v),
              ),
            ],
          ),
          const SizedBox(height: 8),
          SizedBox(
            height: 240,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(18),
              child: FlutterMap(
                mapController: _mapCtrl,
                options: MapOptions(initialCenter: center, initialZoom: driverMarkers.isEmpty ? 7.5 : 12.0),
                children: [
                  TileLayer(
                    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                    userAgentPackageName: 'com.aryservices.admin',
                  ),
                  MarkerLayer(markers: driverMarkers),
                ],
              ),
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 10),
            Text(_error!, style: const TextStyle(color: kAdminRose)),
          ],
          const SizedBox(height: 14),
          Text('Active Trips (${_activeJobs.length})', style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          if (_loading && _activeJobs.isEmpty)
            const Center(child: Padding(padding: EdgeInsets.all(16), child: CircularProgressIndicator()))
          else if (_activeJobs.isEmpty)
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFE2E8F0))),
              child: const Text('No active ride/delivery dispatches right now.', style: TextStyle(color: Colors.black54)),
            )
          else
            ..._activeJobs.map((j) {
              final m = Map<String, dynamic>.from(j as Map);
              return Container(
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFE2E8F0))),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text('${m['serviceType'] ?? 'Trip'} • ${m['customerName'] ?? 'Customer'}', style: const TextStyle(fontWeight: FontWeight.w800)),
                        adminStatusPill(m['status']?.toString() ?? 'requested'),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text('From: ${m['pickupAddress'] ?? '—'}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                    Text('To: ${m['dropoffAddress'] ?? '—'}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                    if (m['driverName'] != null)
                      Text('Driver: ${m['driverName']}', style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: kAdminEmerald)),
                  ],
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _chipStat(String label, String val, Color color) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFE2E8F0))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(val, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w900, color: color)),
          Text(label, style: const TextStyle(fontSize: 11, color: Colors.black54, fontWeight: FontWeight.w600)),
        ],
      ),
    );
  }
}

// ── FINANCE, REMITTANCES & DISPUTES TAB ─────────────────────────────────────
class AdminFinanceTab extends StatefulWidget {
  final VoidCallback onChanged;
  final bool isActive;
  const AdminFinanceTab({super.key, required this.onChanged, this.isActive = false});

  @override
  State<AdminFinanceTab> createState() => _AdminFinanceTabState();
}

class _AdminFinanceTabState extends State<AdminFinanceTab> with WidgetsBindingObserver {
  int _section = 0; // 0: Remittances, 1: Cash Ledger, 2: Payouts & Disputes
  String _partnerFilter = 'all'; // all | provider | driver | due
  bool _loading = true;
  bool _syncing = false;
  bool _foreground = true;
  Timer? _pollTimer;
  List<dynamic> _settlements = [];
  Map<String, dynamic> _cashSummary = {};
  List<dynamic> _cashRecords = [];
  List<dynamic> _partnerReceivables = [];
  Map<String, dynamic> _payoutPreview = {};
  List<dynamic> _disputes = [];
  final Set<String> _busyIds = {};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
    _pollTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (mounted && _foreground && widget.isActive && _busyIds.isEmpty) _load(silent: true);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && widget.isActive) _load(silent: true);
  }

  @override
  void didUpdateWidget(covariant AdminFinanceTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive && !oldWidget.isActive) _load(silent: true);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool silent = false}) async {
    if (silent && (_syncing || _busyIds.isNotEmpty)) return;
    _syncing = true;
    if (!silent) setState(() => _loading = true);
    try {
      final res = await Future.wait([
        AryAdminApi.fetchCommissionSettlements(),
        AryAdminApi.fetchCashPayments(),
        AryAdminApi.fetchPayoutPreview(),
        AryAdminApi.fetchBookings(),
      ]);
      if (!mounted || (silent && _busyIds.isNotEmpty)) return;
      final sett = res[0] as Map<String, dynamic>;
      final cash = res[1] as Map<String, dynamic>;
      final pay = res[2] as Map<String, dynamic>;
      final bookings = res[3] as List<dynamic>;
      setState(() {
        _settlements = (sett['requests'] as List<dynamic>?) ?? [];
        _cashSummary = Map<String, dynamic>.from((cash['summary'] as Map?) ?? {});
        _cashRecords = (cash['records'] as List<dynamic>?) ?? [];
        _partnerReceivables = (cash['partnerReceivables'] as List<dynamic>?) ?? [];
        _payoutPreview = pay;
        _disputes = bookings.where((b) => b is Map && (b['status'] == 'disputed' || b['disputeStatus'] == 'opened')).toList();
      });
    } catch (e) {
      if (mounted && !silent) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    } finally {
      _syncing = false;
      if (mounted && !silent) setState(() => _loading = false);
    }
  }

  Future<void> _reviewRemittance(String id, String decision) async {
    if (_busyIds.contains(id)) return;
    final prevSettlements = List<dynamic>.from(_settlements);
    final nextStatus = decision == 'approve' ? 'approved' : 'rejected';
    setState(() {
      _busyIds.add(id);
      _settlements = _settlements.map((raw) {
        if (raw is Map && raw['id']?.toString() == id) {
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': nextStatus};
        }
        return raw;
      }).toList();
    });
    try {
      await AryAdminApi.reviewCommissionSettlement(id, decision);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(decision == 'approve' ? 'Remittance verified & marked paid' : 'Remittance rejected')),
        );
      }
      unawaited(_load());
      widget.onChanged();
    } catch (e) {
      if (mounted) {
        setState(() => _settlements = prevSettlements);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    } finally {
      if (mounted) setState(() => _busyIds.remove(id));
    }
  }

  Future<void> _prepareBatch() async {
    try {
      final res = await AryAdminApi.preparePayoutManifest();
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('CEFT Transfer Batch Prepared'),
          content: Text(
            'Batch ID: ${res['batchId']}\nEligible Providers: ${res['providerCount']}\nTotal Amount: ${formatLkr(res['totalPayoutAmount'])}',
          ),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK'))],
        ),
      );
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  Future<void> _arbitrate(String id, String action) async {
    if (_busyIds.contains('arb:$id')) return;
    final prevDisputes = List<dynamic>.from(_disputes);
    setState(() {
      _busyIds.add('arb:$id');
      _disputes = _disputes.where((b) => b is Map && b['id']?.toString() != id).toList();
    });
    try {
      await AryAdminApi.arbitrateBooking(id, action, 'Resolved via ARY Admin mobile');
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Dispute arbitrated')));
      unawaited(_load());
      widget.onChanged();
    } catch (e) {
      if (mounted) {
        setState(() => _disputes = prevDisputes);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    } finally {
      if (mounted) setState(() => _busyIds.remove('arb:$id'));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          child: SizedBox(
            width: double.infinity,
            child: SegmentedButton<int>(
              segments: const [
                ButtonSegment(value: 0, label: Text('Remits')),
                ButtonSegment(value: 1, label: Text('Cash')),
                ButtonSegment(value: 2, label: Text('Payouts')),
              ],
              selected: {_section},
              onSelectionChanged: (s) => setState(() => _section = s.first),
            ),
          ),
        ),
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : RefreshIndicator(
                  onRefresh: _load,
                  child: _section == 0
                      ? _buildRemittances()
                      : _section == 1
                          ? _buildCashLedger()
                          : _buildPayoutsAndDisputes(),
                ),
        ),
      ],
    );
  }

  Widget _buildRemittances() {
    if (_settlements.isEmpty) {
      return ListView(children: const [SizedBox(height: 90), Center(child: Text('No partner commission bank transfers yet.', style: TextStyle(color: Colors.black54)))]);
    }
    return ListView.separated(
      padding: const EdgeInsets.all(16),
      itemCount: _settlements.length,
      separatorBuilder: (_, _) => const SizedBox(height: 10),
      itemBuilder: (_, i) {
        final r = _settlements[i] as Map<String, dynamic>;
        final status = r['status']?.toString() ?? 'pending';
        return Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(child: Text(r['partnerName']?.toString() ?? 'Partner', style: const TextStyle(fontWeight: FontWeight.w800))),
                  adminStatusPill(status),
                ],
              ),
              const SizedBox(height: 6),
              Text('${formatLkr(r['amount'])}  •  Ref: ${r['bankReference']}', style: const TextStyle(fontWeight: FontWeight.w700, color: kAdminEmerald)),
              if (status == 'pending') ...[
                const SizedBox(height: 10),
                Row(
                  children: [
                    FilledButton(
                      style: FilledButton.styleFrom(backgroundColor: kAdminEmerald),
                      onPressed: () => _reviewRemittance(r['id'].toString(), 'approve'),
                      child: const Text('Verify & Paid'),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      onPressed: () => _reviewRemittance(r['id'].toString(), 'reject'),
                      child: const Text('Reject'),
                    ),
                  ],
                ),
              ],
            ],
          ),
        );
      },
    );
  }

  Widget _buildCashLedger() {
    final partners = _partnerReceivables
        .whereType<Map>()
        .map((raw) => Map<String, dynamic>.from(raw))
        .where((p) {
      if (_partnerFilter == 'provider') return p['partnerType'] == 'provider';
      if (_partnerFilter == 'driver') return p['partnerType'] == 'driver';
      if (_partnerFilter == 'due') {
        final due = (p['outstandingCommissionDue'] as num?)?.toDouble() ?? 0;
        final up = (p['upcomingCommission'] as num?)?.toDouble() ?? 0;
        return due > 0 || up > 0;
      }
      return true;
    }).toList();

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: kAdminSlate, borderRadius: BorderRadius.circular(18)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('SUPER ADMIN COMMISSION RECEIVABLES', style: TextStyle(color: Colors.white60, fontSize: 11, fontWeight: FontWeight.w800)),
                const SizedBox(height: 6),
                Text(
                  'Due Now: ${formatLkr(_cashSummary['totalCommissionOutstanding'] ?? _cashSummary['superAdminCommissionCollected'] ?? 0)}',
                  style: const TextStyle(color: Colors.white, fontSize: 21, fontWeight: FontWeight.w900),
                ),
                const SizedBox(height: 4),
                Text(
                  'Cash Collected: ${formatLkr(_cashSummary['totalCollected'] ?? 0)}  •  Total Comm: ${formatLkr(_cashSummary['superAdminCommissionCollected'] ?? 0)}',
                  style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                ),
                const SizedBox(height: 2),
                Text(
                  'Remitted Paid: ${formatLkr(_cashSummary['totalCommissionRemitted'] ?? 0)}  •  Upcoming (Pending Jobs): ${formatLkr(_cashSummary['superAdminCommissionPending'] ?? 0)}',
                  style: const TextStyle(color: Color(0xFF86EFAC), fontSize: 12),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          const Text('Partner-Wise Commission Due (By Service)', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          SizedBox(
            height: 38,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                ('all', 'ALL PARTNERS'),
                ('due', 'HAS DUE'),
                ('provider', 'PROVIDERS'),
                ('driver', 'DRIVERS'),
              ].map((f) {
                return Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(f.$2, style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700)),
                    selected: _partnerFilter == f.$1,
                    onSelected: (_) => setState(() => _partnerFilter = f.$1),
                  ),
                );
              }).toList(),
            ),
          ),
          const SizedBox(height: 10),
          if (partners.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: Text('No providers or drivers match this filter.', style: TextStyle(color: Colors.black54)),
            )
          else
            ...partners.map((p) {
              final isDriver = p['partnerType'] == 'driver';
              final dueNow = (p['outstandingCommissionDue'] as num?)?.toDouble() ?? 0;
              final upcoming = (p['upcomingCommission'] as num?)?.toDouble() ?? 0;
              final earned = (p['commissionEarnedByAdmin'] as num?)?.toDouble() ?? 0;
              final remitted = (p['remittedPaid'] as num?)?.toDouble() ?? 0;
              final pendingRev = (p['remittedPendingReview'] as num?)?.toDouble() ?? 0;
              final breakdown = (p['serviceBreakdown'] as List<dynamic>? ?? [])
                  .whereType<Map>()
                  .map((raw) => Map<String, dynamic>.from(raw))
                  .toList();

              return Container(
                margin: const EdgeInsets.only(bottom: 10),
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: dueNow > 0 ? const Color(0xFFFCD34D) : const Color(0xFFE2E8F0)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(p['partnerName']?.toString() ?? 'Partner', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
                              const SizedBox(height: 2),
                              Text(
                                '${isDriver ? 'DRIVER' : 'PROVIDER'} • ${p['primaryServiceLabel'] ?? ''} (${p['defaultRatePercent'] ?? 8}%)',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: isDriver ? const Color(0xFF1D4ED8) : kAdminEmerald,
                                ),
                              ),
                              if ((p['partnerPhone']?.toString() ?? '').isNotEmpty || (p['partnerLocation']?.toString() ?? '').isNotEmpty)
                                Text(
                                  '${p['partnerPhone'] ?? ''} ${(p['partnerLocation']?.toString() ?? '').isNotEmpty ? '• ${p['partnerLocation']}' : ''}',
                                  style: const TextStyle(fontSize: 11.5, color: Colors.black54),
                                ),
                            ],
                          ),
                        ),
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                              decoration: BoxDecoration(
                                color: dueNow > 0 ? const Color(0xFFFEF3C7) : const Color(0xFFDCFCE7),
                                borderRadius: BorderRadius.circular(12),
                              ),
                              child: Text(
                                'Due: ${formatLkr(dueNow)}',
                                style: TextStyle(
                                  fontWeight: FontWeight.w900,
                                  fontSize: 12.5,
                                  color: dueNow > 0 ? const Color(0xFF92400E) : const Color(0xFF166534),
                                ),
                              ),
                            ),
                            if (upcoming > 0) ...[
                              const SizedBox(height: 4),
                              Text('Upcoming: ${formatLkr(upcoming)}', style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: Color(0xFF0369A1))),
                            ],
                          ],
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    if (breakdown.isEmpty)
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        decoration: BoxDecoration(color: const Color(0xFFF8FAFC), borderRadius: BorderRadius.circular(10)),
                        child: Text(
                          'Rate ${p['defaultRatePercent'] ?? 8}% • No completed cash collections yet',
                          style: const TextStyle(fontSize: 12, color: Colors.black54),
                        ),
                      )
                    else
                      ...breakdown.map((s) {
                        final cCount = (s['collectedCount'] as num?)?.toInt() ?? 0;
                        final pCount = (s['pendingCount'] as num?)?.toInt() ?? 0;
                        final cGross = (s['collectedGross'] as num?)?.toDouble() ?? 0;
                        final cComm = (s['commissionCollected'] as num?)?.toDouble() ?? 0;
                        final pComm = (s['commissionPending'] as num?)?.toDouble() ?? 0;
                        return Container(
                          margin: const EdgeInsets.only(bottom: 5),
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          decoration: BoxDecoration(color: const Color(0xFFF8FAFC), borderRadius: BorderRadius.circular(10)),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text('${s['serviceName']} (${s['ratePercent']}%)', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12.5)),
                                    Text(
                                      [
                                        if (cCount > 0) '$cCount collected (${formatLkr(cGross)})',
                                        if (pCount > 0) '$pCount ongoing',
                                      ].join(' • '),
                                      style: const TextStyle(fontSize: 11.5, color: Colors.black54),
                                    ),
                                  ],
                                ),
                              ),
                              Column(
                                crossAxisAlignment: CrossAxisAlignment.end,
                                children: [
                                  Text(formatLkr(cComm), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13, color: kAdminSlate)),
                                  if (pComm > 0)
                                    Text('+${formatLkr(pComm)} est', style: const TextStyle(fontSize: 10.5, color: Color(0xFF0369A1), fontWeight: FontWeight.w600)),
                                ],
                              ),
                            ],
                          ),
                        );
                      }),
                    if (earned > 0 || remitted > 0 || pendingRev > 0) ...[
                      const SizedBox(height: 6),
                      Text(
                        'Gross Cash: ${formatLkr(p['grossCollected'] ?? 0)}  •  Earned Comm: ${formatLkr(earned)}  •  Paid: ${formatLkr(remitted)}${pendingRev > 0 ? '  •  In Review: ${formatLkr(pendingRev)}' : ''}',
                        style: const TextStyle(fontSize: 11.5, color: Colors.black54),
                      ),
                    ],
                  ],
                ),
              );
            }),
          const SizedBox(height: 10),
          const Text('Recent Cash & Service Records', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          if (_cashRecords.where((rec) => rec is Map && rec['paymentStatus'] != 'not_due' && !const {'cancelled', 'rejected', 'failed_attempt', 'returned'}.contains(rec['status'])).isEmpty)
            const Text('No cash records yet.', style: TextStyle(color: Colors.black54))
          else
            ..._cashRecords
                .where((rec) => rec is Map && rec['paymentStatus'] != 'not_due' && !const {'cancelled', 'rejected', 'failed_attempt', 'returned'}.contains(rec['status']))
                .take(25)
                .map((rec) {
              final m = Map<String, dynamic>.from(rec as Map);
              final commAmt = m['superAdminCommission'];
              final ratePct = m['commissionRatePercent'] ?? 10;
              return Container(
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFE2E8F0))),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(m['serviceType']?.toString() ?? 'Order', style: const TextStyle(fontWeight: FontWeight.w700)),
                          Text('${m['customerName']} → ${m['providerName']}', style: const TextStyle(fontSize: 12, color: Colors.black54)),
                          if (commAmt != null && (commAmt as num) > 0)
                            Text('ARY Commission ($ratePct%): ${formatLkr(commAmt)}', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: kAdminEmerald)),
                        ],
                      ),
                    ),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text(formatLkr(m['amount'] ?? 0), style: const TextStyle(fontWeight: FontWeight.w800)),
                        const SizedBox(height: 4),
                        adminStatusPill(m['paymentStatus']?.toString() ?? 'pending'),
                      ],
                    ),
                  ],
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _buildPayoutsAndDisputes() {
    final candidates = (_payoutPreview['candidates'] as List<dynamic>?) ?? [];
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Provider Wallet Payouts', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              Text('Eligible: ${_payoutPreview['eligibleCount'] ?? 0} • Missing Bank: ${_payoutPreview['missingBankDetailsCount'] ?? 0}', style: const TextStyle(color: Colors.black54)),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: kAdminSlate),
                  onPressed: _prepareBatch,
                  child: const Text('Prepare CEFT Transfer Batch'),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 12),
        if (candidates.isNotEmpty) ...[
          const Text('Ready Wallet Balances', style: TextStyle(fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          ...candidates.map((c) {
            final m = Map<String, dynamic>.from(c as Map);
            return ListTile(
              tileColor: Colors.white,
              title: Text(m['fullName']?.toString() ?? 'Provider'),
              subtitle: Text('${m['bankName'] ?? 'No bank'} • ${m['accountNumber'] ?? ''}'),
              trailing: Text(formatLkr(m['balance']), style: const TextStyle(fontWeight: FontWeight.w800, color: kAdminEmerald)),
            );
          }),
        ],
        const SizedBox(height: 16),
        Text('Open Disputes (${_disputes.length})', style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        if (_disputes.isEmpty)
          const Text('No disputed bookings right now.', style: TextStyle(color: Colors.black54))
        else
          ..._disputes.map((d) {
            final m = Map<String, dynamic>.from(d as Map);
            final id = m['id'].toString();
            return Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFFCA5A5))),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('${m['serviceName'] ?? 'Booking'} • ${formatLkr(m['baseAmount'])}', style: const TextStyle(fontWeight: FontWeight.w800)),
                  Text('${m['customerName']} vs ${m['providerName']}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 6,
                    children: [
                      OutlinedButton(onPressed: () => _arbitrate(id, 'refund_customer'), child: const Text('Refund')),
                      OutlinedButton(onPressed: () => _arbitrate(id, 'split_50_50'), child: const Text('50/50')),
                      FilledButton(style: FilledButton.styleFrom(backgroundColor: kAdminEmerald), onPressed: () => _arbitrate(id, 'release_provider'), child: const Text('Release')),
                    ],
                  ),
                ],
              ),
            );
          }),
      ],
    );
  }
}

// ── USERS, CONTROLS & AUDIT LOG TAB ──────────────────────────────────────────
class AdminUsersTab extends StatefulWidget {
  final List<dynamic> users;
  final Future<void> Function() onRefresh;
  final Future<void> Function() onSignOut;
  const AdminUsersTab({super.key, required this.users, required this.onRefresh, required this.onSignOut});

  @override
  State<AdminUsersTab> createState() => _AdminUsersTabState();
}

class _AdminUsersTabState extends State<AdminUsersTab> {
  String _query = '';
  String _roleFilter = 'all';

  Future<void> _showUserActions(Map<String, dynamic> u) async {
    final id = u['id'].toString();
    final name = u['fullName']?.toString() ?? 'Account';
    final passCtrl = TextEditingController();
    bool sheetBusy = false;

    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(name, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              Text('${u['accountType']} • ${u['phone'] ?? u['email'] ?? ''} • ${u['location'] ?? ''}', style: const TextStyle(color: Colors.black54)),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: FilledButton(
                      style: FilledButton.styleFrom(backgroundColor: kAdminEmerald),
                      onPressed: sheetBusy
                          ? null
                          : () async {
                              final messenger = ScaffoldMessenger.of(context);
                              setSheet(() => sheetBusy = true);
                              try {
                                await AryAdminApi.updateUserStatus(id, 'active');
                                if (ctx.mounted) Navigator.pop(ctx);
                                unawaited(widget.onRefresh());
                                messenger.showSnackBar(SnackBar(content: Text('$name activated')));
                              } catch (e) {
                                if (ctx.mounted) setSheet(() => sheetBusy = false);
                                messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
                              }
                            },
                      child: sheetBusy ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white)) : const Text('Activate'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton(
                      onPressed: sheetBusy
                          ? null
                          : () async {
                              final messenger = ScaffoldMessenger.of(context);
                              setSheet(() => sheetBusy = true);
                              try {
                                await AryAdminApi.updateUserStatus(id, 'suspended', reason: 'Admin suspension');
                                if (ctx.mounted) Navigator.pop(ctx);
                                unawaited(widget.onRefresh());
                                messenger.showSnackBar(SnackBar(content: Text('$name suspended')));
                              } catch (e) {
                                if (ctx.mounted) setSheet(() => sheetBusy = false);
                                messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
                              }
                            },
                      child: const Text('Suspend'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: passCtrl,
                      decoration: const InputDecoration(labelText: 'New Password (min 6 chars)', border: OutlineInputBorder()),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    style: FilledButton.styleFrom(backgroundColor: kAdminSlate),
                    onPressed: sheetBusy
                        ? null
                        : () async {
                            if (passCtrl.text.trim().length < 6) return;
                            final messenger = ScaffoldMessenger.of(context);
                            setSheet(() => sheetBusy = true);
                            try {
                              await AryAdminApi.resetUserPassword(id, passCtrl.text.trim());
                              if (ctx.mounted) Navigator.pop(ctx);
                              messenger.showSnackBar(SnackBar(content: Text('Password reset for $name')));
                            } catch (e) {
                              if (ctx.mounted) setSheet(() => sheetBusy = false);
                              messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
                            }
                          },
                    child: const Text('Reset'),
                  ),
                ],
              ),
              if (u['accountType'] != 'admin') ...[
                const SizedBox(height: 10),
                TextButton.icon(
                  style: TextButton.styleFrom(foregroundColor: kAdminRose),
                  onPressed: sheetBusy
                      ? null
                      : () async {
                          final messenger = ScaffoldMessenger.of(context);
                          final confirmed = await showDialog<bool>(
                            context: ctx,
                            builder: (dCtx) => AlertDialog(
                              title: const Text('Delete Account Permanently?'),
                              content: Text('Remove "$name" and all active sessions from ARY Services?'),
                              actions: [
                                TextButton(onPressed: () => Navigator.pop(dCtx, false), child: const Text('Cancel')),
                                FilledButton(
                                  style: FilledButton.styleFrom(backgroundColor: kAdminRose),
                                  onPressed: () => Navigator.pop(dCtx, true),
                                  child: const Text('Delete'),
                                ),
                              ],
                            ),
                          );
                          if (confirmed != true) return;
                          setSheet(() => sheetBusy = true);
                          try {
                            await AryAdminApi.deleteUser(id);
                            if (ctx.mounted) Navigator.pop(ctx);
                            unawaited(widget.onRefresh());
                            messenger.showSnackBar(SnackBar(content: Text('Deleted $name')));
                          } catch (e) {
                            if (ctx.mounted) setSheet(() => sheetBusy = false);
                            messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
                          }
                        },
                  icon: const Icon(Icons.delete_outline),
                  label: const Text('Delete Account Permanently'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openAuditLog() async {
    List<dynamic> events = [];
    try {
      events = await AryAdminApi.fetchAuditLog();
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
            const Text('Admin Audit Log', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            if (events.isEmpty)
              const Padding(padding: EdgeInsets.all(24), child: Text('No audit events recorded yet.', style: TextStyle(color: Colors.black54)))
            else
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: events.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (_, i) {
                    final e = events[i] as Map<String, dynamic>;
                    return ListTile(
                      title: Text(e['action']?.toString() ?? 'Event', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
                      subtitle: Text('${e['targetType'] ?? ''} • ${e['createdAt'] ?? ''}', style: const TextStyle(fontSize: 12)),
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final filtered = widget.users.where((raw) {
      if (raw is! Map) return false;
      final roleMatch = _roleFilter == 'all' || raw['accountType'] == _roleFilter;
      if (!roleMatch) return false;
      if (_query.trim().isEmpty) return true;
      final q = _query.trim().toLowerCase();
      return '${raw['fullName'] ?? ''} ${raw['phone'] ?? ''} ${raw['email'] ?? ''} ${raw['nicNumber'] ?? ''}'.toLowerCase().contains(q);
    }).toList();

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 6),
          child: TextField(
            decoration: const InputDecoration(
              prefixIcon: Icon(Icons.search),
              hintText: 'Search name, phone, email or NIC...',
              border: OutlineInputBorder(),
              isDense: true,
            ),
            onChanged: (v) => setState(() => _query = v),
          ),
        ),
        SizedBox(
          height: 46,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            children: ['all', 'customer', 'provider', 'driver', 'admin'].map((r) {
              return Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(
                  label: Text(r.toUpperCase()),
                  selected: _roleFilter == r,
                  onSelected: (_) => setState(() => _roleFilter = r),
                ),
              );
            }).toList(),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: widget.onRefresh,
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
              children: [
                ...filtered.map((raw) {
                  final u = Map<String, dynamic>.from(raw as Map);
                  return Container(
                    margin: const EdgeInsets.only(bottom: 8),
                    child: ListTile(
                      tileColor: Colors.white,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: Color(0xFFE2E8F0))),
                      onTap: () => _showUserActions(u),
                      title: Text(u['fullName']?.toString() ?? 'User', style: const TextStyle(fontWeight: FontWeight.w800)),
                      subtitle: Text('${u['accountType']} • ${u['phone'] ?? u['email'] ?? ''}'),
                      trailing: adminStatusPill(u['status']?.toString() ?? 'active'),
                    ),
                  );
                }),
                const SizedBox(height: 12),
                OutlinedButton.icon(onPressed: _openAuditLog, icon: const Icon(Icons.history), label: const Text('View Security Audit Log')),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  style: OutlinedButton.styleFrom(foregroundColor: kAdminRose),
                  onPressed: widget.onSignOut,
                  icon: const Icon(Icons.logout),
                  label: const Text('Sign Out Admin Console'),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
