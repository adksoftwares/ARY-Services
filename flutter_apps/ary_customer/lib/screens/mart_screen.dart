import 'package:flutter/material.dart';
import '../services/ary_api.dart';

class MartScreen extends StatefulWidget {
  final VoidCallback onRequireLogin;
  final VoidCallback? onOrderPlaced;

  const MartScreen({
    super.key,
    required this.onRequireLogin,
    this.onOrderPlaced,
  });

  @override
  State<MartScreen> createState() => _MartScreenState();
}

class _MartScreenState extends State<MartScreen> {
  final Map<String, int> _cart = {};
  List<dynamic> _products = [];
  bool _loading = true;
  String _query = '';

  @override
  void initState() {
    super.initState();
    _loadProducts();
  }

  Future<void> _loadProducts() async {
    setState(() => _loading = true);
    try {
      final list = await AryCustomerApi.fetchGroceryProducts();
      if (mounted) setState(() => _products = list);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _addToCart(Map<String, dynamic> product) {
    final pid = product['id'].toString();
    final providerId = product['providerId']?.toString();
    // Enforce single-shop cart matching backend rule cleanly
    for (final existingId in _cart.keys) {
      final existingProd = _products.cast<Map?>().firstWhere(
            (p) => p?['id']?.toString() == existingId,
            orElse: () => null,
          );
      if (existingProd != null && existingProd['providerId']?.toString() != providerId) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Order from one shop at a time — clear current cart to switch shops.')),
        );
        return;
      }
    }
    setState(() => _cart[pid] = (_cart[pid] ?? 0) + 1);
  }

  Future<void> _openCheckoutSheet() async {
    if (AryCustomerApi.token == null || AryCustomerApi.token!.isEmpty) {
      widget.onRequireLogin();
      return;
    }
    final addrCtrl = TextEditingController(text: (AryCustomerApi.currentUser?['location'] ?? '').toString());
    final phoneCtrl = TextEditingController(text: (AryCustomerApi.currentUser?['phone'] ?? '').toString());
    bool submitting = false;
    String? formError;

    double total = 0;
    final itemsPayload = <Map<String, dynamic>>[];
    for (final entry in _cart.entries) {
      final prod = _products.cast<Map?>().firstWhere((p) => p?['id']?.toString() == entry.key, orElse: () => null);
      if (prod != null) {
        total += ((prod['price'] as num?)?.toDouble() ?? 0) * entry.value;
        itemsPayload.add({'productId': entry.key, 'quantity': entry.value});
      }
    }

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
          padding: EdgeInsets.fromLTRB(18, 18, 18, MediaQuery.of(ctx).viewInsets.bottom + 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Checkout · LKR ${total.toStringAsFixed(0)} (Cash on Delivery)', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
              const SizedBox(height: 12),
              TextField(controller: addrCtrl, decoration: const InputDecoration(labelText: 'Delivery Address', border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextField(controller: phoneCtrl, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Contact Phone (+94)', border: OutlineInputBorder())),
              if (formError != null) ...[
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFEF2F2),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: const Color(0xFFFCA5A5)),
                  ),
                  child: Text(formError!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12.5, fontWeight: FontWeight.w600)),
                ),
              ],
              const SizedBox(height: 14),
              ElevatedButton(
                style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF15803D), foregroundColor: Colors.white, minimumSize: const Size.fromHeight(48)),
                onPressed: submitting
                    ? null
                    : () async {
                        if (addrCtrl.text.trim().length < 3 || phoneCtrl.text.trim().length < 9) {
                          setSheetState(() => formError = 'Enter a valid delivery address and Sri Lankan mobile number.');
                          return;
                        }
                        setSheetState(() {
                          submitting = true;
                          formError = null;
                        });
                        try {
                          await AryCustomerApi.placeGroceryOrder(
                            items: itemsPayload,
                            deliveryAddress: addrCtrl.text,
                            phone: phoneCtrl.text,
                          );
                          if (ctx.mounted) Navigator.pop(ctx);
                          if (mounted) {
                            setState(() => _cart.clear());
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(content: Text('Grocery order placed! Check Activity tab for status.')),
                            );
                          }
                          widget.onOrderPlaced?.call();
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
                    : const Text('Place Cash Order', style: TextStyle(fontWeight: FontWeight.w800)),
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final visible = _products.whereType<Map>().where((p) {
      if (_query.trim().isEmpty) return true;
      final q = _query.trim().toLowerCase();
      return [p['name'], p['category'], p['providerName'], p['brand']].any((v) => (v ?? '').toString().toLowerCase().contains(q));
    }).toList();

    final cartCount = _cart.values.fold<int>(0, (s, v) => s + v);

    return SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('ARY Mart & Fresh Shops', style: TextStyle(fontSize: 21, fontWeight: FontWeight.w900, color: Color(0xFF174D3D))),
                const SizedBox(height: 8),
                TextField(
                  onChanged: (v) => setState(() => _query = v),
                  decoration: InputDecoration(
                    isDense: true,
                    prefixIcon: const Icon(Icons.search),
                    hintText: 'Search groceries, rice, vegetables, shops...',
                    filled: true,
                    fillColor: Colors.white,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : visible.isEmpty
                    ? const Center(child: Text('No grocery products available right now.'))
                    : RefreshIndicator(
                        onRefresh: _loadProducts,
                        child: ListView.builder(
                          padding: const EdgeInsets.fromLTRB(16, 4, 16, 80),
                          itemCount: visible.length,
                          itemBuilder: (_, idx) {
                            final p = Map<String, dynamic>.from(visible[idx]);
                            final pid = p['id'].toString();
                            final qty = _cart[pid] ?? 0;
                            return Card(
                              elevation: 0,
                              color: Colors.white,
                              margin: const EdgeInsets.only(bottom: 10),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: Color(0xFFE2E8F0))),
                              child: ListTile(
                                title: Text((p['name'] ?? '').toString(), style: const TextStyle(fontWeight: FontWeight.w800)),
                                subtitle: Text('${p['providerName'] ?? 'Local Mart'} · ${p['packSize'] ?? ''} ${p['unit'] ?? ''}'),
                                trailing: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Text('LKR ${p['price']}', style: const TextStyle(fontWeight: FontWeight.w900, color: Color(0xFF174D3D))),
                                    const SizedBox(width: 8),
                                    if (qty == 0)
                                      IconButton.filled(
                                        style: IconButton.styleFrom(backgroundColor: const Color(0xFF15803D)),
                                        onPressed: () => _addToCart(p),
                                        icon: const Icon(Icons.add, size: 18),
                                      )
                                    else
                                      Row(
                                        children: [
                                          IconButton(
                                            onPressed: () => setState(() {
                                              if (qty <= 1) {
                                                _cart.remove(pid);
                                              } else {
                                                _cart[pid] = qty - 1;
                                              }
                                            }),
                                            icon: const Icon(Icons.remove_circle_outline),
                                          ),
                                          Text('$qty', style: const TextStyle(fontWeight: FontWeight.w900)),
                                          IconButton(
                                            onPressed: () => _addToCart(p),
                                            icon: const Icon(Icons.add_circle_outline, color: Color(0xFF15803D)),
                                          ),
                                        ],
                                      ),
                                  ],
                                ),
                              ),
                            );
                          },
                        ),
                      ),
          ),
          if (cartCount > 0)
            Container(
              padding: const EdgeInsets.all(14),
              color: Colors.white,
              child: ElevatedButton.icon(
                style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF15803D), foregroundColor: Colors.white, minimumSize: const Size.fromHeight(48)),
                onPressed: _openCheckoutSheet,
                icon: const Icon(Icons.shopping_bag),
                label: Text('Checkout Cart ($cartCount items)', style: const TextStyle(fontWeight: FontWeight.w800)),
              ),
            ),
        ],
      ),
    );
  }
}
