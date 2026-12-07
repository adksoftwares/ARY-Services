import 'dart:async';
import 'package:flutter/material.dart';
import '../services/provider_api.dart';

const kEmerald = Color(0xFF174D3D);
const kEmeraldLight = Color(0xFFECFDF5);
const kAmber = Color(0xFFB45309);
const kSlate = Color(0xFF0F172A);

String formatLkr(dynamic value) {
  final n = value is num ? value : num.tryParse(value?.toString() ?? '') ?? 0;
  return 'LKR ${n.toStringAsFixed(n % 1 == 0 ? 0 : 2)}';
}

Widget statusPill(String status) {
  final normalized = status.toLowerCase();
  Color bg = const Color(0xFFF1F5F9);
  Color fg = const Color(0xFF475569);
  if (['active', 'accepted', 'completed', 'delivered', 'paid', 'cash_collected', 'approved', 'verified'].contains(normalized)) {
    bg = const Color(0xFFDCFCE7);
    fg = const Color(0xFF166534);
  } else if (['pending', 'requested', 'quoted', 'preparing', 'in_progress', 'ready_for_pickup'].contains(normalized)) {
    bg = const Color(0xFFFEF3C7);
    fg = const Color(0xFF92400E);
  } else if (['rejected', 'cancelled', 'suspended', 'disputed'].contains(normalized)) {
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

// ── MART ORDERS & INVENTORY TAB ─────────────────────────────────────────────
class ProviderMartTab extends StatefulWidget {
  final VoidCallback onDataChanged;
  final bool isActive;
  const ProviderMartTab({super.key, required this.onDataChanged, this.isActive = false});

  @override
  State<ProviderMartTab> createState() => _ProviderMartTabState();
}

class _ProviderMartTabState extends State<ProviderMartTab> with WidgetsBindingObserver {
  int _section = 0; // 0: Orders, 1: Inventory
  bool _loading = AryProviderApi.cachedMartOrders.isEmpty && AryProviderApi.cachedMartProducts.isEmpty;
  bool _syncing = false;
  bool _foreground = true;
  Timer? _pollTimer;
  String? _error;
  List<dynamic> _orders = List<dynamic>.from(AryProviderApi.cachedMartOrders);
  List<dynamic> _products = List<dynamic>.from(AryProviderApi.cachedMartProducts);
  final Set<String> _busyIds = {};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load(silent: !_loading);
    _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (mounted && _foreground && widget.isActive && _busyIds.isEmpty) {
        _load(silent: true);
      }
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && widget.isActive) _load(silent: true);
  }

  @override
  void didUpdateWidget(covariant ProviderMartTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive && !oldWidget.isActive) {
      _load(silent: true);
    }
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
    if (!silent) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final results = await Future.wait([
        AryProviderApi.fetchMartOrders(),
        AryProviderApi.fetchMyProducts(),
      ]);
      if (mounted && (!silent || _busyIds.isEmpty)) {
        setState(() {
          _orders = results[0];
          _products = results[1];
          _error = null;
        });
      }
    } catch (e) {
      if (mounted && !silent) {
        setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      _syncing = false;
      if (mounted && !silent) setState(() => _loading = false);
    }
  }

  Future<void> _advanceOrder(String id, String nextStatus) async {
    if (_busyIds.contains(id)) return;
    final prevOrders = List<dynamic>.from(_orders);
    setState(() {
      _busyIds.add(id);
      _orders = _orders.map((raw) {
        if (raw is Map && raw['id']?.toString() == id) {
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': nextStatus};
        }
        return raw;
      }).toList();
    });
    try {
      await AryProviderApi.updateMartOrderStatus(id, nextStatus);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Order updated to $nextStatus')));
      }
      unawaited(_load());
      widget.onDataChanged();
    } catch (e) {
      if (mounted) {
        setState(() => _orders = prevOrders);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _busyIds.remove(id));
    }
  }

  Future<void> _collectOrderCash(Map<String, dynamic> order) async {
    final id = order['id'].toString();
    if (_busyIds.contains(id)) return;
    final amount = num.tryParse('${order['total'] ?? 0}') ?? 0;
    final prevOrders = List<dynamic>.from(_orders);
    setState(() {
      _busyIds.add(id);
      _orders = _orders.map((raw) {
        if (raw is Map && raw['id']?.toString() == id) {
          return <String, dynamic>{...Map<String, dynamic>.from(raw), 'paymentStatus': 'cash_collected'};
        }
        return raw;
      }).toList();
    });
    try {
      await AryProviderApi.recordMartCashPayment(id, amount);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Cash pickup recorded')));
      }
      unawaited(_load());
      widget.onDataChanged();
    } catch (e) {
      if (mounted) {
        setState(() => _orders = prevOrders);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _busyIds.remove(id));
    }
  }

  Future<void> _openProductSheet([Map<String, dynamic>? existing]) async {
    final nameCtrl = TextEditingController(text: existing?['name']?.toString() ?? '');
    final catCtrl = TextEditingController(text: existing?['category']?.toString() ?? 'Rice');
    final packCtrl = TextEditingController(text: existing?['packSize']?.toString() ?? '1');
    final priceCtrl = TextEditingController(text: existing?['price']?.toString() ?? '');
    final stockCtrl = TextEditingController(text: existing?['stock']?.toString() ?? '10');
    final skuCtrl = TextEditingController(text: existing?['sku']?.toString() ?? '');
    String unitGroup = existing?['unitGroup']?.toString() ?? 'weight';
    String unit = existing?['unit']?.toString() ?? 'kg';
    bool saving = false;
    String? formError;

    const unitsMap = {
      'weight': ['kg', 'g'],
      'volume': ['L', 'ml'],
      'count': ['piece', 'pack', 'box', 'bottle', 'can', 'dozen'],
      'gas': ['kg_cylinder'],
    };

    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) => Padding(
          padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  existing == null ? 'Add Grocery / Shop Product' : 'Edit Product',
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 12),
                TextField(controller: nameCtrl, decoration: const InputDecoration(labelText: 'Product Name', border: OutlineInputBorder())),
                const SizedBox(height: 10),
                TextField(controller: catCtrl, decoration: const InputDecoration(labelText: 'Category (e.g. Rice, Oil, Beverages)', border: OutlineInputBorder())),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: unitGroup,
                        decoration: const InputDecoration(labelText: 'Type', border: OutlineInputBorder()),
                        items: unitsMap.keys.map((g) => DropdownMenuItem(value: g, child: Text(g))).toList(),
                        onChanged: (v) {
                          if (v == null) return;
                          setModalState(() {
                            unitGroup = v;
                            unit = unitsMap[v]!.first;
                          });
                        },
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: unitsMap[unitGroup]!.contains(unit) ? unit : unitsMap[unitGroup]!.first,
                        decoration: const InputDecoration(labelText: 'Unit', border: OutlineInputBorder()),
                        items: unitsMap[unitGroup]!.map((u) => DropdownMenuItem(value: u, child: Text(u))).toList(),
                        onChanged: (v) {
                          if (v != null) setModalState(() => unit = v);
                        },
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: packCtrl,
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        decoration: const InputDecoration(labelText: 'Pack Size', border: OutlineInputBorder()),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: priceCtrl,
                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        decoration: const InputDecoration(labelText: 'Price (LKR)', border: OutlineInputBorder()),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: stockCtrl,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(labelText: 'Stock', border: OutlineInputBorder()),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                TextField(controller: skuCtrl, decoration: const InputDecoration(labelText: 'SKU (Optional)', border: OutlineInputBorder())),
                if (formError != null) ...[
                  const SizedBox(height: 10),
                  Text(formError!, style: const TextStyle(color: Color(0xFFB91C1C), fontWeight: FontWeight.w600)),
                ],
                const SizedBox(height: 14),
                FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: kEmerald, padding: const EdgeInsets.symmetric(vertical: 14)),
                  onPressed: saving
                      ? null
                      : () async {
                          setModalState(() {
                            saving = true;
                            formError = null;
                          });
                          try {
                            final payload = {
                              'name': nameCtrl.text.trim(),
                              'category': catCtrl.text.trim(),
                              'unitGroup': unitGroup,
                              'unit': unit,
                              'packSize': double.tryParse(packCtrl.text.trim()) ?? 1,
                              'price': double.tryParse(priceCtrl.text.trim()) ?? -1,
                              'stock': int.tryParse(stockCtrl.text.trim()) ?? -1,
                              'sku': skuCtrl.text.trim(),
                              'isAvailable': true,
                            };
                            if (existing == null) {
                              await AryProviderApi.createProduct(payload);
                            } else {
                              await AryProviderApi.updateProduct(existing['id'].toString(), payload);
                            }
                            if (ctx.mounted) Navigator.pop(ctx, true);
                          } catch (e) {
                            setModalState(() {
                              formError = e.toString().replaceFirst('Exception: ', '');
                              saving = false;
                            });
                          }
                        },
                  child: saving
                      ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : Text(existing == null ? 'Save Product' : 'Update Product'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (saved == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: _section == 1 && _error == null
          ? FloatingActionButton.extended(
              backgroundColor: kEmerald,
              foregroundColor: Colors.white,
              onPressed: () => _openProductSheet(),
              icon: const Icon(Icons.add),
              label: const Text('Add Product'),
            )
          : null,
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: SizedBox(
              width: double.infinity,
              child: SegmentedButton<int>(
                segments: [
                  ButtonSegment(value: 0, icon: const Icon(Icons.receipt_long, size: 18), label: Text('Orders (${_orders.length})')),
                  ButtonSegment(value: 1, icon: const Icon(Icons.inventory_2_outlined, size: 18), label: Text('Inventory (${_products.length})')),
                ],
                selected: {_section},
                onSelectionChanged: (s) => setState(() => _section = s.first),
              ),
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Icon(Icons.storefront_outlined, size: 46, color: Colors.black38),
                              const SizedBox(height: 10),
                              Text(_error!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.black54)),
                              const SizedBox(height: 12),
                              OutlinedButton.icon(onPressed: _load, icon: const Icon(Icons.refresh), label: const Text('Retry')),
                            ],
                          ),
                        ),
                      )
                    : RefreshIndicator(
                        onRefresh: _load,
                        child: _section == 0 ? _buildOrdersList() : _buildInventoryList(),
                      ),
          ),
        ],
      ),
    );
  }

  Widget _buildOrdersList() {
    final visibleOrders = _orders.where((o) => o is Map && !const {'cancelled', 'rejected'}.contains(o['status'])).toList();
    if (visibleOrders.isEmpty) {
      return ListView(
        children: const [
          SizedBox(height: 90),
          Center(child: Text('No store or grocery orders yet.', style: TextStyle(color: Colors.black54))),
        ],
      );
    }
    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      itemCount: visibleOrders.length,
      separatorBuilder: (_, _) => const SizedBox(height: 10),
      itemBuilder: (_, i) {
        final o = Map<String, dynamic>.from(visibleOrders[i] as Map);
        final orderIdRaw = o['id']?.toString() ?? '';
        final shortOrderId = orderIdRaw.isNotEmpty ? orderIdRaw.split('-').last.toUpperCase() : '';
        final status = o['status']?.toString() ?? 'pending';
        final deliveryStatus = o['deliveryStatus']?.toString() ?? '';
        final pickupPin = o['deliveryPickupPin']?.toString();
        final driverName = o['deliveryDriverName']?.toString();
        final items = (o['items'] as List<dynamic>?) ?? [];
        final itemNames = items.whereType<Map>().map((it) => '${it['quantity'] ?? 1}x ${it['name'] ?? 'Item'}').join(', ');
        final hasDriver = o['deliveryJobId'] != null && o['deliveryJobId'].toString().isNotEmpty;
        final num subtotalVal = (o['subtotal'] as num?) ?? (o['total'] as num?) ?? 0;
        final num riderFeeVal = (o['deliveryFee'] as num?) ?? 0;
        final badgeStatus = deliveryStatus == 'picked_up'
            ? 'picked_up'
            : deliveryStatus == 'in_transit'
                ? 'in_transit'
                : deliveryStatus == 'arrived_pickup'
                    ? 'at_shop'
                    : status;
        final showPickupPin = pickupPin != null &&
            pickupPin.isNotEmpty &&
            !const {'picked_up', 'in_transit', 'delivered', 'cancelled', 'rejected'}.contains(deliveryStatus) &&
            !const {'delivered', 'cancelled', 'rejected'}.contains(status);
        return Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: const Color(0xFFE2E8F0)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          o['customerName']?.toString() ?? 'Customer',
                          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                        ),
                        if (shortOrderId.isNotEmpty)
                          Text(
                            'Order #$shortOrderId',
                            style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: Colors.black54),
                          ),
                      ],
                    ),
                  ),
                  statusPill(badgeStatus),
                ],
              ),
              const SizedBox(height: 6),
              if (itemNames.isNotEmpty) ...[
                Text(
                  itemNames,
                  style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Color(0xFF0F172A)),
                ),
                const SizedBox(height: 3),
              ],
              Text(
                riderFeeVal > 0
                    ? 'Shop Items: ${formatLkr(subtotalVal)} • Rider Fee: ${formatLkr(riderFeeVal)} • Total COD: ${formatLkr(o['total'])}'
                    : '${items.length} item(s) • ${formatLkr(o['total'])}',
                style: const TextStyle(fontWeight: FontWeight.w700, color: kEmerald, fontSize: 13),
              ),
              if (deliveryStatus.isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  'Delivery: ${deliveryStatus.replaceAll('_', ' ').toUpperCase()}${driverName != null && driverName.isNotEmpty ? ' · Rider: $driverName' : ''}',
                  style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: Color(0xFF0F766E)),
                ),
              ],
              if (o['deliveryAddress'] != null) ...[
                const SizedBox(height: 4),
                Text('📍 ${o['deliveryAddress']}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
              ],
              if (showPickupPin) ...[
                const SizedBox(height: 10),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  decoration: BoxDecoration(
                    color: deliveryStatus == 'arrived_pickup' ? const Color(0xFFFEF3C7) : const Color(0xFFECFDF5),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: deliveryStatus == 'arrived_pickup' ? const Color(0xFFF59E0B) : const Color(0xFFA7F3D0),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            'SHOP PICKUP PIN${shortOrderId.isNotEmpty ? ' (#$shortOrderId)' : ''}',
                            style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Color(0xFF065F46)),
                          ),
                          SelectableText(
                            pickupPin,
                            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900, letterSpacing: 3, color: Color(0xFF064E3B)),
                          ),
                        ],
                      ),
                      const SizedBox(height: 3),
                      Text(
                        deliveryStatus == 'arrived_pickup'
                            ? 'Rider has arrived at your shop! Give this 6-digit PIN to hand over the order.'
                            : 'Share this 6-digit Pickup PIN with the delivery rider when they arrive at your shop.',
                        style: const TextStyle(fontSize: 11.5, color: Color(0xFF065F46)),
                      ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  if (status == 'pending') ...[
                    FilledButton(
                      style: FilledButton.styleFrom(backgroundColor: kEmerald),
                      onPressed: () => _advanceOrder(o['id'].toString(), 'accepted'),
                      child: const Text('Accept'),
                    ),
                    OutlinedButton(
                      onPressed: () => _advanceOrder(o['id'].toString(), 'cancelled'),
                      child: const Text('Cancel'),
                    ),
                  ],
                  if (status == 'accepted')
                    FilledButton(
                      style: FilledButton.styleFrom(backgroundColor: kEmerald),
                      onPressed: () => _advanceOrder(o['id'].toString(), 'preparing'),
                      child: const Text('Mark Preparing'),
                    ),
                  if (status == 'preparing')
                    FilledButton(
                      style: FilledButton.styleFrom(backgroundColor: kEmerald),
                      onPressed: () => _advanceOrder(o['id'].toString(), 'ready_for_pickup'),
                      child: const Text('Ready for Pickup'),
                    ),
                  if (status == 'ready_for_pickup' && !hasDriver && o['paymentStatus'] != 'cash_collected')
                    FilledButton.icon(
                      style: FilledButton.styleFrom(backgroundColor: const Color(0xFF047857)),
                      onPressed: () => _collectOrderCash(o),
                      icon: const Icon(Icons.payments_outlined, size: 16),
                      label: const Text('Confirm Pickup Cash'),
                    ),
                ],
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildInventoryList() {
    if (_products.isEmpty) {
      return ListView(
        children: const [
          SizedBox(height: 90),
          Center(child: Text('No products yet. Tap "+ Add Product" below.', style: TextStyle(color: Colors.black54))),
        ],
      );
    }
    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 84),
      itemCount: _products.length,
      separatorBuilder: (_, _) => const SizedBox(height: 10),
      itemBuilder: (_, i) {
        final p = Map<String, dynamic>.from(_products[i] as Map);
        return Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: const Color(0xFFE2E8F0)),
          ),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(p['name']?.toString() ?? 'Item', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
                    const SizedBox(height: 3),
                    Text('${p['category']} • ${p['packSize']} ${p['unit']}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                    const SizedBox(height: 4),
                    Text('${formatLkr(p['price'])}  |  Stock: ${p['stock']}', style: const TextStyle(fontWeight: FontWeight.w700, color: kEmerald)),
                  ],
                ),
              ),
              IconButton(
                onPressed: () => _openProductSheet(p),
                icon: const Icon(Icons.edit_outlined),
              ),
              IconButton(
                onPressed: () async {
                  final ok = await showDialog<bool>(
                    context: context,
                    builder: (ctx) => AlertDialog(
                      title: const Text('Remove Product?'),
                      content: Text('Delete "${p['name'] ?? 'this product'}" from your inventory?'),
                      actions: [
                        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                        FilledButton(
                          style: FilledButton.styleFrom(backgroundColor: const Color(0xFFDC2626)),
                          onPressed: () => Navigator.pop(ctx, true),
                          child: const Text('Delete'),
                        ),
                      ],
                    ),
                  );
                  if (ok != true) return;
                  final pid = p['id'].toString();
                  final prevProducts = List<dynamic>.from(_products);
                  setState(() => _products = _products.where((item) => item is Map && item['id']?.toString() != pid).toList());
                  try {
                    await AryProviderApi.deleteProduct(pid);
                    unawaited(_load());
                  } catch (e) {
                    if (mounted) {
                      setState(() => _products = prevProducts);
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                      );
                    }
                  }
                },
                icon: const Icon(Icons.delete_outline, color: Color(0xFFDC2626)),
              ),
            ],
          ),
        );
      },
    );
  }
}

// ── WALLET & COMMISSION REMITTANCE TAB ───────────────────────────────────────
class ProviderWalletTab extends StatefulWidget {
  final bool isActive;
  const ProviderWalletTab({super.key, this.isActive = false});

  @override
  State<ProviderWalletTab> createState() => _ProviderWalletTabState();
}

class _ProviderWalletTabState extends State<ProviderWalletTab> with WidgetsBindingObserver {
  bool _loading = AryProviderApi.cachedWallet.isEmpty && AryProviderApi.cachedCommission.isEmpty;
  bool _syncing = false;
  bool _foreground = true;
  Timer? _pollTimer;
  String? _error;
  Map<String, dynamic> _wallet = Map<String, dynamic>.from(AryProviderApi.cachedWallet);
  Map<String, dynamic> _commission = Map<String, dynamic>.from(AryProviderApi.cachedCommission);
  Map<String, dynamic> _bank = Map<String, dynamic>.from(AryProviderApi.cachedBank);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load(silent: !_loading);
    _pollTimer = Timer.periodic(const Duration(seconds: 6), (_) {
      if (mounted && _foreground && widget.isActive) _load(silent: true);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && widget.isActive) _load(silent: true);
  }

  @override
  void didUpdateWidget(covariant ProviderWalletTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive && !oldWidget.isActive) {
      _load(silent: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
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
      final walletFuture = AryProviderApi.fetchWallet();
      final commFuture = AryProviderApi.fetchCommissionAccount();
      final bankFuture = AryProviderApi.fetchBankDetails().catchError((_) => <String, dynamic>{});
      final res = await Future.wait([walletFuture, commFuture, bankFuture]);
      if (mounted) {
        setState(() {
          _wallet = res[0];
          _commission = res[1];
          _bank = res[2];
          _error = null;
        });
      }
    } catch (e) {
      if (mounted && !silent) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      _syncing = false;
      if (mounted && !silent) setState(() => _loading = false);
    }
  }

  Future<void> _openRemittanceSheet() async {
    final avail = (_commission['availableToSubmit'] as num?)?.toInt() ?? 0;
    final amountCtrl = TextEditingController(text: avail > 0 ? '$avail' : '');
    final refCtrl = TextEditingController();
    bool submitting = false;
    String? err;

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
              const Text('Submit ARY Commission Transfer', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              const SizedBox(height: 6),
              Text('Available commission due: LKR $avail', style: const TextStyle(color: Colors.black54)),
              const SizedBox(height: 12),
              TextField(
                controller: amountCtrl,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'Amount Paid (LKR)', border: OutlineInputBorder()),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: refCtrl,
                decoration: const InputDecoration(labelText: 'Bank Slip / CEFT Reference', border: OutlineInputBorder()),
              ),
              if (err != null) ...[
                const SizedBox(height: 10),
                Text(err!, style: const TextStyle(color: Color(0xFFB91C1C), fontWeight: FontWeight.w600)),
              ],
              const SizedBox(height: 14),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: kEmerald, padding: const EdgeInsets.symmetric(vertical: 14)),
                onPressed: submitting
                    ? null
                    : () async {
                        final amt = int.tryParse(amountCtrl.text.trim()) ?? 0;
                        setModal(() {
                          submitting = true;
                          err = null;
                        });
                        try {
                          await AryProviderApi.submitCommissionRemittance(amt, refCtrl.text);
                          if (ctx.mounted) Navigator.pop(ctx, true);
                        } catch (e) {
                          setModal(() {
                            err = e.toString().replaceFirst('Exception: ', '');
                            submitting = false;
                          });
                        }
                      },
                child: submitting
                    ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('Submit Transfer Receipt'),
              ),
            ],
          ),
        ),
      ),
    );
    if (ok == true) _load();
  }

  Future<void> _openBankSheet() async {
    final bankCtrl = TextEditingController(text: _bank['bankName']?.toString() ?? '');
    final holderCtrl = TextEditingController(text: _bank['bankAccountName']?.toString() ?? '');
    final branchCtrl = TextEditingController(text: _bank['bankBranch']?.toString() ?? '');
    final acctCtrl = TextEditingController();
    bool saving = false;
    String? err;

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
              const Text('Payout Bank Account', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              const SizedBox(height: 12),
              TextField(controller: bankCtrl, decoration: const InputDecoration(labelText: 'Bank Name (e.g. Commercial Bank)', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: holderCtrl, decoration: const InputDecoration(labelText: 'Account Holder Name', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: branchCtrl, decoration: const InputDecoration(labelText: 'Branch Name', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: acctCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Account Number', border: OutlineInputBorder())),
              if (err != null) ...[
                const SizedBox(height: 10),
                Text(err!, style: const TextStyle(color: Color(0xFFB91C1C), fontWeight: FontWeight.w600)),
              ],
              const SizedBox(height: 14),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: kEmerald, padding: const EdgeInsets.symmetric(vertical: 14)),
                onPressed: saving
                    ? null
                    : () async {
                        setModal(() {
                          saving = true;
                          err = null;
                        });
                        try {
                          await AryProviderApi.updateBankProfile(
                            bankName: bankCtrl.text,
                            bankAccountName: holderCtrl.text,
                            bankBranch: branchCtrl.text,
                            bankAccount: acctCtrl.text.trim(),
                          );
                          if (ctx.mounted) Navigator.pop(ctx, true);
                        } catch (e) {
                          setModal(() {
                            err = e.toString().replaceFirst('Exception: ', '');
                            saving = false;
                          });
                        }
                      },
                child: saving
                    ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('Save Bank Details'),
              ),
            ],
          ),
        ),
      ),
    );
    if (ok == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(_error!, style: const TextStyle(color: Color(0xFFB91C1C))),
            const SizedBox(height: 10),
            OutlinedButton(onPressed: _load, child: const Text('Retry')),
          ],
        ),
      );
    }
    final ledger = (_wallet['ledger'] as List<dynamic>?) ?? [];
    final requests = (_commission['requests'] as List<dynamic>?) ?? [];
    final aryBank = (_commission['bankDetails'] as Map<String, dynamic>?) ?? {};

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              gradient: const LinearGradient(colors: [Color(0xFF0F3D2E), kEmerald]),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('WALLET & EARNINGS', style: TextStyle(color: Colors.white70, fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 0.8)),
                const SizedBox(height: 6),
                Text(formatLkr(_wallet['balance'] ?? _wallet['totalEarnings'] ?? 0), style: const TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.w900)),
                const SizedBox(height: 6),
                Text(
                  'Completed Jobs: ${_wallet['completedJobsCount'] ?? 0}  •  Lifetime: ${formatLkr(_wallet['totalEarnings'] ?? 0)}',
                  style: const TextStyle(color: Colors.white70, fontSize: 13),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('ARY Commission Account', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
                const SizedBox(height: 8),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text('Due: ${formatLkr(_commission['due'] ?? 0)}'),
                    Text('Pending: ${formatLkr(_commission['pending'] ?? 0)}', style: const TextStyle(color: kAmber)),
                    Text('Paid: ${formatLkr(_commission['paid'] ?? 0)}', style: const TextStyle(color: kEmerald)),
                  ],
                ),
                if (aryBank['instructionsConfigured'] == true) ...[
                  const SizedBox(height: 8),
                  Text('Transfer to ${aryBank['bankName']} • ${aryBank['accountNumber']} (${aryBank['accountName']})', style: const TextStyle(fontSize: 12, color: Colors.black54)),
                ],
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton(
                        style: FilledButton.styleFrom(backgroundColor: kEmerald),
                        onPressed: _openRemittanceSheet,
                        child: const Text('Submit Transfer'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: OutlinedButton(
                        onPressed: _openBankSheet,
                        child: Text(_bank['hasBankAccount'] == true ? 'Bank •••${_bank['accountLast4']}' : 'Add Payout Bank'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          const Text('Recent Commission Transfers', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 8),
          if (requests.isEmpty)
            const Text('No transfer references submitted yet.', style: TextStyle(color: Colors.black54))
          else
            ...requests.take(10).map((r) {
              final m = r as Map<String, dynamic>;
              return ListTile(
                tileColor: Colors.white,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                title: Text('${formatLkr(m['amount'])} • Ref ${m['bankReference']}'),
                subtitle: Text('${m['submittedAt'] ?? ''}'),
                trailing: statusPill(m['status']?.toString() ?? 'pending'),
              );
            }),
          const SizedBox(height: 16),
          const Text('Wallet Ledger', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 8),
          if (ledger.isEmpty)
            const Text('No wallet ledger entries yet.', style: TextStyle(color: Colors.black54))
          else
            ...ledger.take(12).map((item) {
              final l = item as Map<String, dynamic>;
              return ListTile(
                tileColor: Colors.white,
                title: Text(l['description']?.toString() ?? 'Transaction'),
                subtitle: Text(l['createdAt']?.toString() ?? ''),
                trailing: Text(formatLkr(l['amount']), style: const TextStyle(fontWeight: FontWeight.w800, color: kEmerald)),
              );
            }),
        ],
      ),
    );
  }
}

// ── SERVICES, REVIEWS & PROFILE TAB ──────────────────────────────────────────
class ProviderProfileTab extends StatefulWidget {
  final Map<String, dynamic> user;
  final Future<void> Function() onSignOut;
  final bool isActive;
  const ProviderProfileTab({super.key, required this.user, required this.onSignOut, this.isActive = false});

  @override
  State<ProviderProfileTab> createState() => _ProviderProfileTabState();
}

class _ProviderProfileTabState extends State<ProviderProfileTab> with WidgetsBindingObserver {
  bool _loading = AryProviderApi.cachedServices.isEmpty;
  bool _syncing = false;
  bool _foreground = true;
  Timer? _pollTimer;
  Map<String, dynamic> _servicesData = Map<String, dynamic>.from(AryProviderApi.cachedServices);
  List<dynamic> _requests = List<dynamic>.from(AryProviderApi.cachedServiceRequests);
  List<dynamic> _reviews = List<dynamic>.from((AryProviderApi.cachedReviews['reviews'] as List<dynamic>?) ?? []);
  double _avgRating = (AryProviderApi.cachedReviews['averageRating'] as num?)?.toDouble() ?? 5.0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load(silent: !_loading);
    _pollTimer = Timer.periodic(const Duration(seconds: 6), (_) {
      if (mounted && _foreground && widget.isActive) _load(silent: true);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && widget.isActive) _load(silent: true);
  }

  @override
  void didUpdateWidget(covariant ProviderProfileTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive && !oldWidget.isActive) {
      _load(silent: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool silent = false}) async {
    if (silent && _syncing) return;
    _syncing = true;
    if (!silent) setState(() => _loading = true);
    try {
      final res = await Future.wait([
        AryProviderApi.fetchServices(),
        AryProviderApi.fetchMyServiceRequests().catchError((_) => <dynamic>[]),
        AryProviderApi.fetchReviews().catchError((_) => <String, dynamic>{}),
      ]);
      if (mounted) {
        final rev = res[2] as Map<String, dynamic>;
        setState(() {
          _servicesData = res[0] as Map<String, dynamic>;
          _requests = res[1] as List<dynamic>;
          _reviews = (rev['reviews'] as List<dynamic>?) ?? [];
          _avgRating = (rev['averageRating'] as num?)?.toDouble() ?? 5.0;
        });
      }
    } catch (_) {
    } finally {
      _syncing = false;
      if (mounted && !silent) setState(() => _loading = false);
    }
  }

  Future<void> _editRatesSheet() async {
    final baseCtrl = TextEditingController(text: _servicesData['baseCharge']?.toString() ?? 'LKR 2,000');
    final callCtrl = TextEditingController(text: _servicesData['callOutFee']?.toString() ?? 'LKR 500');
    final tagsCtrl = TextEditingController(
      text: ((_servicesData['services'] as List<dynamic>?) ?? []).join(', '),
    );
    bool saving = false;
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
              const Text('Rates & Offered Services', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              const SizedBox(height: 12),
              TextField(controller: baseCtrl, decoration: const InputDecoration(labelText: 'Base Charge (e.g. LKR 2,000)', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: callCtrl, decoration: const InputDecoration(labelText: 'Call-Out Fee', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: tagsCtrl, maxLines: 2, decoration: const InputDecoration(labelText: 'Skills / Services (comma separated)', border: OutlineInputBorder())),
              if (formError != null) ...[
                const SizedBox(height: 10),
                Text(formError!, style: const TextStyle(color: Color(0xFFB91C1C), fontWeight: FontWeight.w600)),
              ],
              const SizedBox(height: 14),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: kEmerald, padding: const EdgeInsets.symmetric(vertical: 14)),
                onPressed: saving
                    ? null
                    : () async {
                        setModal(() {
                          saving = true;
                          formError = null;
                        });
                        try {
                          final list = tagsCtrl.text.split(',').map((e) => e.trim()).where((e) => e.isNotEmpty).toList();
                          await AryProviderApi.updateServices(
                            services: list,
                            baseCharge: baseCtrl.text.trim(),
                            callOutFee: callCtrl.text.trim(),
                          );
                          if (ctx.mounted) Navigator.pop(ctx, true);
                        } catch (e) {
                          if (ctx.mounted) {
                            setModal(() {
                              saving = false;
                              formError = e.toString().replaceFirst('Exception: ', '');
                            });
                          }
                        }
                      },
                child: saving
                    ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('Save Changes'),
              ),
            ],
          ),
        ),
      ),
    );
    if (ok == true) _load();
  }

  Future<void> _requestExtraServiceSheet() async {
    String slug = 'electrical-repair';
    final nameCtrl = TextEditingController();
    final descCtrl = TextEditingController();
    final chargeCtrl = TextEditingController(text: '2500');
    String? err;
    bool sending = false;

    final ok = await showModalBottomSheet<bool>(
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
                const Text('Request Additional Service', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: slug,
                  decoration: const InputDecoration(labelText: 'Category', border: OutlineInputBorder()),
                  items: AryProviderApi.serviceCategories.entries
                      .map((e) => DropdownMenuItem(value: e.key, child: Text(e.value)))
                      .toList(),
                  onChanged: (v) {
                    if (v != null) setModal(() => slug = v);
                  },
                ),
                const SizedBox(height: 10),
                TextField(controller: nameCtrl, decoration: const InputDecoration(labelText: 'Service Name', border: OutlineInputBorder())),
                const SizedBox(height: 10),
                TextField(controller: descCtrl, maxLines: 2, decoration: const InputDecoration(labelText: 'Description (min 10 chars)', border: OutlineInputBorder())),
                const SizedBox(height: 10),
                TextField(controller: chargeCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Starting Charge (LKR)', border: OutlineInputBorder())),
                if (err != null) ...[
                  const SizedBox(height: 8),
                  Text(err!, style: const TextStyle(color: Color(0xFFB91C1C), fontWeight: FontWeight.w600)),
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
                            await AryProviderApi.requestExtraService(
                              categorySlug: slug,
                              serviceName: nameCtrl.text,
                              description: descCtrl.text,
                              baseCharge: int.tryParse(chargeCtrl.text.trim()) ?? 0,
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
                      : const Text('Submit to Admin'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (ok == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    final u = widget.user;
    if (_loading) return const Center(child: CircularProgressIndicator());
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18), border: Border.all(color: const Color(0xFFE2E8F0))),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    CircleAvatar(
                      radius: 24,
                      backgroundColor: kEmeraldLight,
                      child: Text(
                        (u['fullName']?.toString().isNotEmpty == true ? u['fullName'].toString()[0] : 'P').toUpperCase(),
                        style: const TextStyle(color: kEmerald, fontWeight: FontWeight.w900, fontSize: 18),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(u['fullName']?.toString() ?? 'Provider', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                          Text('${u['categoryName'] ?? 'Service Partner'} • ${u['location'] ?? 'Sri Lanka'}', style: const TextStyle(color: Colors.black54, fontSize: 12.5)),
                        ],
                      ),
                    ),
                    statusPill(u['status']?.toString() ?? 'pending'),
                  ],
                ),
                const SizedBox(height: 12),
                Text('Phone: ${u['phone'] ?? '—'}  •  NIC: ${u['nicNumber'] ?? '—'}', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(child: FilledButton(style: FilledButton.styleFrom(backgroundColor: kEmerald), onPressed: _editRatesSheet, child: const Text('Edit Rates'))),
                    const SizedBox(width: 8),
                    Expanded(child: OutlinedButton(onPressed: _requestExtraServiceSheet, child: const Text('+ Service'))),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(16), border: Border.all(color: const Color(0xFFE2E8F0))),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Pricing (${_servicesData['operatingMode'] ?? 'shop'})', style: const TextStyle(fontWeight: FontWeight.w800)),
                const SizedBox(height: 6),
                Text('Base Charge: ${_servicesData['baseCharge'] ?? '—'}  •  Call-Out: ${_servicesData['callOutFee'] ?? '—'}', style: const TextStyle(color: Colors.black87)),
              ],
            ),
          ),
          if (_requests.isNotEmpty) ...[
            const SizedBox(height: 14),
            const Text('Additional Service Requests', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
            const SizedBox(height: 8),
            ..._requests.map((r) {
              final m = r as Map<String, dynamic>;
              return ListTile(
                tileColor: Colors.white,
                title: Text(m['serviceName']?.toString() ?? 'Service'),
                subtitle: Text('${m['categoryName']} • LKR ${m['baseCharge']}'),
                trailing: statusPill(m['status']?.toString() ?? 'pending'),
              );
            }),
          ],
          const SizedBox(height: 14),
          Text('Customer Reviews (${_avgRating.toStringAsFixed(1)} ★)', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
          const SizedBox(height: 8),
          if (_reviews.isEmpty)
            const Text('No reviews yet.', style: TextStyle(color: Colors.black54))
          else
            ..._reviews.take(10).map((r) {
              final m = r as Map<String, dynamic>;
              return Container(
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12), border: Border.all(color: const Color(0xFFE2E8F0))),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(m['customerName']?.toString() ?? 'Customer', style: const TextStyle(fontWeight: FontWeight.w700)),
                        Text('${m['rating'] ?? 5} ★', style: const TextStyle(color: kAmber, fontWeight: FontWeight.w800)),
                      ],
                    ),
                    if ((m['comment']?.toString() ?? '').isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(m['comment'].toString(), style: const TextStyle(fontSize: 13)),
                    ],
                  ],
                ),
              );
            }),
          const SizedBox(height: 20),
          OutlinedButton.icon(
            style: OutlinedButton.styleFrom(foregroundColor: const Color(0xFFB91C1C), padding: const EdgeInsets.symmetric(vertical: 14)),
            onPressed: widget.onSignOut,
            icon: const Icon(Icons.logout),
            label: const Text('Sign Out'),
          ),
        ],
      ),
    );
  }
}
