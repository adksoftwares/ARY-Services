import 'dart:async';
import 'package:flutter/material.dart';
import '../services/ary_api.dart';

class ServiceCategoryItem {
  final String slug;
  final String label;
  final IconData icon;
  final Color tint;

  const ServiceCategoryItem(this.slug, this.label, this.icon, this.tint);
}

const List<ServiceCategoryItem> kServiceCategories = [
  ServiceCategoryItem('all', 'All Services', Icons.apps_rounded, Color(0xFF174D3D)),
  ServiceCategoryItem('electrical-repair', 'Electrician', Icons.bolt_rounded, Color(0xFFD97706)),
  ServiceCategoryItem('plumbing', 'Plumbing', Icons.water_drop_rounded, Color(0xFF0284C7)),
  ServiceCategoryItem('other-services', 'AC, Cleaning & Repairs', Icons.cleaning_services_rounded, Color(0xFF7C3AED)),
  ServiceCategoryItem('beauty-personal-care', 'Beauty & Salon', Icons.spa_rounded, Color(0xFFDB2777)),
  ServiceCategoryItem('online-services', 'Online Services', Icons.laptop_mac_rounded, Color(0xFF0D9488)),
  ServiceCategoryItem('food-shops', 'Food & Catering', Icons.restaurant_rounded, Color(0xFFEA580C)),
  ServiceCategoryItem('grocery-products', 'Grocery & Shops', Icons.storefront_rounded, Color(0xFF15803D)),
];

const List<String> kBookingTimeSlots = [
  'Morning (9 AM - 12 PM)',
  'Afternoon (1 PM - 5 PM)',
  'Evening (5 PM - 8 PM)',
  'Emergency (ASAP)',
];

class ServicesScreen extends StatefulWidget {
  final String initialCategory;
  final String initialQuery;
  final VoidCallback onRequireLogin;
  final VoidCallback? onBookingCreated;
  final bool isActive;

  const ServicesScreen({
    super.key,
    this.initialCategory = 'all',
    this.initialQuery = '',
    required this.onRequireLogin,
    this.onBookingCreated,
    this.isActive = false,
  });

  @override
  State<ServicesScreen> createState() => _ServicesScreenState();
}

class _ServicesScreenState extends State<ServicesScreen> with WidgetsBindingObserver {
  final TextEditingController _searchController = TextEditingController();
  late String _selectedCategory;
  bool _loading = true;
  bool _syncing = false;
  bool _foreground = true;
  Timer? _pollTimer;
  String? _error;
  List<dynamic> _providers = [];
  List<ServiceCategoryItem> _categories = List<ServiceCategoryItem>.from(kServiceCategories);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _selectedCategory = widget.initialCategory;
    _searchController.text = widget.initialQuery;
    _applyCachedCategories();
    _applyLocalProvidersFallback();
    _loadCategories();
    _loadProviders(silent: _providers.isNotEmpty);
    _pollTimer = Timer.periodic(const Duration(seconds: 6), (_) {
      if (mounted && _foreground && widget.isActive) {
        _loadCategories();
        _loadProviders(silent: true);
      }
    });
  }

  void _applyCachedCategories() {
    if (AryCustomerApi.cachedServiceCategories.isEmpty) return;
    _buildCategoryListFromApi(AryCustomerApi.cachedServiceCategories, setDirectly: true);
  }

  void _buildCategoryListFromApi(List<dynamic> rawItems, {bool setDirectly = false}) {
    final bySlug = {for (final item in kServiceCategories) item.slug: item};
    final built = <ServiceCategoryItem>[
      bySlug['all']!,
    ];
    final seen = <String>{'all'};
    for (final raw in rawItems) {
      if (raw is! Map) continue;
      final slug = (raw['slug'] ?? '').toString().trim();
      final name = (raw['name'] ?? '').toString().trim();
      if (slug.isEmpty || name.isEmpty || seen.contains(slug)) continue;
      seen.add(slug);
      final known = bySlug[slug];
      built.add(known ?? ServiceCategoryItem(slug, name, Icons.miscellaneous_services_rounded, const Color(0xFF0F766E)));
    }
    if (setDirectly) {
      _categories = built;
    } else if (mounted) {
      setState(() => _categories = built);
    }
  }

  Future<void> _loadCategories() async {
    final items = await AryCustomerApi.fetchServiceCategories();
    if (items.isNotEmpty) {
      _buildCategoryListFromApi(items);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && widget.isActive) {
      _loadCategories();
      _loadProviders(silent: true);
    }
  }

  @override
  void didUpdateWidget(covariant ServicesScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.initialCategory != oldWidget.initialCategory || widget.initialQuery != oldWidget.initialQuery) {
      _selectedCategory = widget.initialCategory;
      _searchController.text = widget.initialQuery;
      _applyLocalProvidersFallback();
      _loadCategories();
      _loadProviders(silent: _providers.isNotEmpty);
    } else if (widget.isActive && !oldWidget.isActive) {
      _loadCategories();
      _loadProviders(silent: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  void _applyLocalProvidersFallback() {
    final base = AryCustomerApi.cachedProviders;
    if (base.isEmpty) return;
    final cat = _selectedCategory.trim().toLowerCase();
    final q = _searchController.text.trim().toLowerCase();
    final filtered = base.whereType<Map>().where((p) {
      if (cat.isNotEmpty && cat != 'all') {
        final pCat = (p['category'] ?? '').toString().toLowerCase();
        final pCatName = (p['categoryName'] ?? '').toString().toLowerCase();
        final services = (p['approvedServices'] as List<dynamic>?) ?? [];
        final hasSvc = services.any((s) => s is Map && (s['categorySlug'] ?? '').toString().toLowerCase() == cat);
        if (pCat != cat && !pCatName.contains(cat) && !hasSvc) return false;
      }
      if (q.isNotEmpty) {
        final services = (p['approvedServices'] as List<dynamic>?) ?? [];
        final hit = [p['fullName'], p['location'], p['category'], p['categoryName']]
                .any((v) => (v ?? '').toString().toLowerCase().contains(q)) ||
            services.any((s) =>
                s is Map &&
                ((s['serviceName'] ?? '').toString().toLowerCase().contains(q) ||
                    (s['description'] ?? '').toString().toLowerCase().contains(q)));
        if (!hit) return false;
      }
      return true;
    }).toList();
    setState(() {
      _providers = filtered;
      _loading = false;
      _error = null;
    });
  }

  Future<void> _loadProviders({bool silent = false}) async {
    if (silent && _syncing) return;
    _syncing = true;
    if (!silent && _providers.isEmpty) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final list = await AryCustomerApi.fetchProviders(
        category: _selectedCategory,
        query: _searchController.text,
      );
      if (mounted) {
        setState(() {
          _providers = list;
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

  void _openBookingSheet(Map<String, dynamic> provider) {
    if (AryCustomerApi.token == null || AryCustomerApi.token!.isEmpty) {
      widget.onRequireLogin();
      return;
    }

    final approvedServices = (provider['approvedServices'] as List<dynamic>?)
            ?.whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList() ??
        [];

    Map<String, dynamic>? chosenService = approvedServices.isNotEmpty ? approvedServices.first : null;
    final addrCtrl = TextEditingController(
      text: (AryCustomerApi.currentUser?['location'] ?? '').toString(),
    );
    final problemCtrl = TextEditingController();
    String selectedSlot = kBookingTimeSlots.first;
    DateTime selectedDate = DateTime.now();
    bool submitting = false;
    String? formError;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) {
          final formattedDate =
              '${selectedDate.year}-${selectedDate.month.toString().padLeft(2, '0')}-${selectedDate.day.toString().padLeft(2, '0')}';
          final chargeText = (chosenService?['baseCharge'] ?? provider['baseCharge'] ?? '').toString().trim();

          return Padding(
            padding: EdgeInsets.fromLTRB(18, 14, 18, MediaQuery.of(ctx).viewInsets.bottom + 24),
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 42,
                      height: 4,
                      margin: const EdgeInsets.only(bottom: 14),
                      decoration: BoxDecoration(color: Colors.grey.shade300, borderRadius: BorderRadius.circular(99)),
                    ),
                  ),
                  Text(
                    'Book ${provider['fullName'] ?? 'Verified Partner'}',
                    style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w900),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${provider['categoryName'] ?? 'Service'} · ${chargeText.isNotEmpty ? chargeText : 'Provider quote after inspection'}',
                    style: const TextStyle(color: Color(0xFF15803D), fontWeight: FontWeight.w700, fontSize: 13),
                  ),
                  if (approvedServices.isNotEmpty) ...[
                    const SizedBox(height: 14),
                    const Text('Select Service', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 8,
                      runSpacing: 6,
                      children: approvedServices.map((svc) {
                        final selected = chosenService?['id'] == svc['id'];
                        return ChoiceChip(
                          label: Text('${svc['serviceName']}${svc['baseCharge'] != null ? ' (${svc['baseCharge']})' : ''}'),
                          selected: selected,
                          selectedColor: const Color(0xFFDCFCE7),
                          onSelected: (_) => setSheetState(() => chosenService = svc),
                        );
                      }).toList(),
                    ),
                  ],
                  const SizedBox(height: 12),
                  TextField(
                    controller: addrCtrl,
                    decoration: InputDecoration(
                      labelText: 'Service Address',
                      hintText: 'No 12, Main Street, Kandy / Batticaloa',
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          icon: const Icon(Icons.calendar_today, size: 16),
                          label: Text('Date: $formattedDate'),
                          onPressed: () async {
                            final picked = await showDatePicker(
                              context: ctx,
                              initialDate: selectedDate,
                              firstDate: DateTime.now(),
                              lastDate: DateTime.now().add(const Duration(days: 60)),
                            );
                            if (picked != null) setSheetState(() => selectedDate = picked);
                          },
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  const Text('Preferred Time Slot', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: kBookingTimeSlots.map((slot) {
                      return ChoiceChip(
                        label: Text(slot, style: const TextStyle(fontSize: 11.5)),
                        selected: selectedSlot == slot,
                        selectedColor: const Color(0xFFDCFCE7),
                        onSelected: (_) => setSheetState(() => selectedSlot = slot),
                      );
                    }).toList(),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: problemCtrl,
                    maxLines: 3,
                    decoration: InputDecoration(
                      labelText: 'Describe the work needed',
                      hintText: 'e.g. Inspect main trip switch & fix kitchen socket',
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
                    ),
                  ),
                  const SizedBox(height: 10),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(
                      color: const Color(0xFFECFDF5),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: const Row(
                      children: [
                        Icon(Icons.payments_outlined, size: 18, color: Color(0xFF15803D)),
                        SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Pay cash on job completion · Covered by ARY Verified Partner Guarantee',
                            style: TextStyle(fontSize: 12, color: Color(0xFF065F46), fontWeight: FontWeight.w600),
                          ),
                        ),
                      ],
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
                      child: Text(formError!, style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12.5, fontWeight: FontWeight.w600)),
                    ),
                  ],
                  const SizedBox(height: 14),
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF174D3D),
                      foregroundColor: Colors.white,
                      minimumSize: const Size.fromHeight(50),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                    onPressed: submitting
                        ? null
                        : () async {
                            if (addrCtrl.text.trim().isEmpty || problemCtrl.text.trim().length < 5) {
                              setSheetState(() {
                                formError = 'Please enter a service address and describe the work (min 5 chars).';
                              });
                              return;
                            }
                            setSheetState(() {
                              submitting = true;
                              formError = null;
                            });
                            try {
                              await AryCustomerApi.createBooking(
                                providerId: provider['id'].toString(),
                                categorySlug: (chosenService?['categorySlug'] ?? provider['category'] ?? 'other-services').toString(),
                                serviceId: chosenService?['id']?.toString(),
                                serviceAddress: addrCtrl.text,
                                bookingDate: formattedDate,
                                bookingTime: selectedSlot,
                                problemDescription: problemCtrl.text,
                              );
                              if (ctx.mounted) Navigator.pop(ctx);
                              if (mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  const SnackBar(content: Text('Booking request sent! Check the Activity tab for updates.')),
                                );
                              }
                              widget.onBookingCreated?.call();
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
                        : const Text('Confirm Service Booking (Cash)', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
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
    return SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Home & Local Services', style: TextStyle(fontSize: 21, fontWeight: FontWeight.w900, color: Color(0xFF174D3D))),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _searchController,
                        onChanged: (_) => _applyLocalProvidersFallback(),
                        onSubmitted: (_) => _loadProviders(silent: _providers.isNotEmpty),
                        decoration: InputDecoration(
                          isDense: true,
                          prefixIcon: const Icon(Icons.search),
                          hintText: 'Search electrician, plumber, AC, cleaning...',
                          filled: true,
                          fillColor: Colors.white,
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    ElevatedButton(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF174D3D),
                        foregroundColor: Colors.white,
                        minimumSize: const Size(56, 46),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                      onPressed: _loadProviders,
                      child: const Text('Find'),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                SizedBox(
                  height: 38,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    itemCount: _categories.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 8),
                    itemBuilder: (_, idx) {
                      final cat = _categories[idx];
                      final active = _selectedCategory == cat.slug;
                      return ChoiceChip(
                        label: Text(cat.label),
                        selected: active,
                        selectedColor: const Color(0xFF174D3D),
                        labelStyle: TextStyle(
                          color: active ? Colors.white : const Color(0xFF0F172A),
                          fontWeight: FontWeight.w700,
                          fontSize: 12.5,
                        ),
                        onSelected: (_) {
                          setState(() => _selectedCategory = cat.slug);
                          _applyLocalProvidersFallback();
                          _loadProviders(silent: _providers.isNotEmpty);
                        },
                      );
                    },
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? Center(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(_error!, textAlign: TextAlign.center),
                            const SizedBox(height: 8),
                            ElevatedButton(onPressed: _loadProviders, child: const Text('Retry')),
                          ],
                        ),
                      )
                    : _providers.isEmpty
                        ? const Center(child: Text('No matching verified providers found.'))
                        : RefreshIndicator(
                            onRefresh: _loadProviders,
                            child: ListView.builder(
                              padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
                              itemCount: _providers.length,
                              itemBuilder: (_, idx) => _buildProviderCard(Map<String, dynamic>.from(_providers[idx] as Map)),
                            ),
                          ),
          ),
        ],
      ),
    );
  }

  Widget _buildProviderCard(Map<String, dynamic> p) {
    final name = (p['fullName'] ?? 'Service Partner').toString();
    final categoryName = (p['categoryName'] ?? 'General Services').toString();
    final location = (p['location'] ?? 'Sri Lanka').toString();
    final rating = (p['rating'] as num?)?.toDouble();
    final reviewCount = (p['reviewCount'] as num?)?.toInt() ?? 0;
    final baseCharge = (p['baseCharge'] ?? '').toString().trim();
    final services = (p['approvedServices'] as List<dynamic>?)?.whereType<Map>().toList() ?? [];

    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      color: Colors.white,
      elevation: 0,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: Color(0xFFE2E8F0))),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                CircleAvatar(
                  radius: 22,
                  backgroundColor: const Color(0xFFD9EBE1),
                  child: Text(name.isNotEmpty ? name[0].toUpperCase() : 'P', style: const TextStyle(color: Color(0xFF174D3D), fontWeight: FontWeight.w900)),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Flexible(child: Text(name, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16), overflow: TextOverflow.ellipsis)),
                          const SizedBox(width: 6),
                          const Icon(Icons.verified, size: 16, color: Color(0xFF15803D)),
                        ],
                      ),
                      Text('$categoryName · $location', style: const TextStyle(color: Colors.black54, fontSize: 12.5)),
                    ],
                  ),
                ),
                if (rating != null)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(color: const Color(0xFFFEF3C7), borderRadius: BorderRadius.circular(99)),
                    child: Text('★ ${rating.toStringAsFixed(1)} ($reviewCount)', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 11.5, color: Color(0xFF92400E))),
                  ),
              ],
            ),
            if (services.isNotEmpty) ...[
              const SizedBox(height: 10),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: services.take(3).map((s) {
                  return Container(
                    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                    decoration: BoxDecoration(color: const Color(0xFFF8FAFC), borderRadius: BorderRadius.circular(8), border: Border.all(color: const Color(0xFFE2E8F0))),
                    child: Text('${s['serviceName']}${s['baseCharge'] != null ? ' · ${s['baseCharge']}' : ''}', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
                  );
                }).toList(),
              ),
            ],
            const SizedBox(height: 12),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  baseCharge.isNotEmpty ? baseCharge : 'Quote on request',
                  style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 15, color: Color(0xFF174D3D)),
                ),
                ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF174D3D),
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  ),
                  onPressed: () => _openBookingSheet(p),
                  child: const Text('Book Service', style: TextStyle(fontWeight: FontWeight.w800)),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
