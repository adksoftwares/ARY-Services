import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutatePersistentState, mutatePersistentStates, readPersistentState, getUserById } from './storage.js';
import { calculateCommission } from './commissionPolicy.js';


const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseDataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const dataFile = path.join(baseDataDir, 'grocery-products.json');
const COLLECTION = 'grocery_products';
const EMPTY_PRODUCTS = [];
const ordersFile = path.join(baseDataDir, 'grocery-orders.json');
const EMPTY_ORDERS = [];
const driverServicesFile = path.join(baseDataDir, 'driver-services.json');
const EMPTY_DRIVER_STATE = { applications: [], jobs: [], presence: {} };

function cleanProduct(body = {}) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const product = {
    name: String(source.name || '').trim().slice(0, 120),
    category: String(source.category || 'Other').trim().slice(0, 80),
    brand: String(source.brand || '').trim().slice(0, 80),
    unitGroup: String(source.unitGroup || 'count'),
    unit: String(source.unit || 'piece'),
    packSize: Number(source.packSize),
    price: Number(source.price),
    stock: Number(source.stock),
    lowStock: Number(source.lowStock ?? 5),
    sku: String(source.sku || '').trim().slice(0, 80),
    description: String(source.description || '').trim().slice(0, 500),
    isAvailable: source.isAvailable !== false
  };

  if (
    !product.name ||
    !Number.isFinite(product.packSize) || product.packSize <= 0 ||
    !Number.isFinite(product.price) || product.price < 0 ||
    !Number.isSafeInteger(product.stock) || product.stock < 0 ||
    !Number.isSafeInteger(product.lowStock) || product.lowStock < 0
  ) {
    throw new Error('Enter a valid product name, pack size, price and whole-number stock quantity.');
  }

  const allowedUnits = {
    weight: ['g', 'kg'],
    volume: ['ml', 'L'],
    count: ['piece', 'egg_tray', 'dozen', 'pack', 'box', 'bottle', 'can', 'sachet'],
    length: ['cm', 'm'],
    area: ['sqft'],
    gas: ['kg_cylinder']
  };

  if (!allowedUnits[product.unitGroup]?.includes(product.unit)) {
    throw new Error('Invalid selling unit for selected unit type.');
  }

  return product;
}

function isGroceryProvider(user) {
  return user?.accountType === 'provider' &&
    (user?.category === 'grocery-products' || (Array.isArray(user?.approvedServices) && user.approvedServices.some(service => service.categorySlug === 'grocery-products'))) &&
    user?.status === 'active';
}

let productsCache = null;
let productsCacheExpiresAt = 0;

async function getProducts() {
  if (process.env.NODE_ENV !== 'test' && productsCache && productsCacheExpiresAt > Date.now()) {
    return productsCache;
  }
  const stored = await readPersistentState(COLLECTION, dataFile, EMPTY_PRODUCTS);
  const list = Array.isArray(stored) ? stored : [];
  if (process.env.NODE_ENV !== 'test') {
    productsCache = list;
    productsCacheExpiresAt = Date.now() + 5000;
  }
  return list;
}

async function mutateProducts(mutator) {
  const res = await mutatePersistentState(COLLECTION, dataFile, EMPTY_PRODUCTS, async (stored) => {
    if (!Array.isArray(stored)) {
      throw new Error('Grocery inventory storage is invalid; refusing to overwrite existing data.');
    }
    return mutator(stored);
  });
  productsCache = null;
  productsCacheExpiresAt = 0;
  return res;
}

async function cancelOrderAndRestoreStock({ orderId, actorId, canCancel, allowedStatuses }) {
  let cancelledOrder = null;
  let cancelledDriverJob = null;
  const outcomes = await mutatePersistentStates([
    {
      collection: 'grocery_orders', fallbackFile: ordersFile, fallbackValue: EMPTY_ORDERS,
      mutator: orders => {
        if (!Array.isArray(orders)) throw new Error('Grocery order storage is invalid.');
        const order = orders.find(item => item.id === orderId);
        if (!order || !canCancel(order)) return { missing: true };
        if (!allowedStatuses.includes(order.status)) return { conflict: 'This order can no longer be cancelled.' };
        order.status = 'cancelled';
        order.deliveryStatus = 'cancelled';
        order.updatedAt = new Date().toISOString();
        order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
        order.statusHistory.push({ status: 'cancelled', at: order.updatedAt, by: actorId });
        cancelledOrder = order;
        return { order };
      }
    },
    {
      collection: 'driver-services', fallbackFile: driverServicesFile, fallbackValue: EMPTY_DRIVER_STATE,
      mutator: state => {
        if (!cancelledOrder?.deliveryJobId) return true;
        state.jobs = Array.isArray(state.jobs) ? state.jobs : [];
        const job = state.jobs.find(item => item.id === cancelledOrder.deliveryJobId);
        if (!job) return true;
        if (job.driverId || job.status !== 'requested') {
          const error = new Error('A delivery driver has already accepted this order. Contact ARY support before cancelling.');
          error.status = 409;
          throw error;
        }
        job.status = 'cancelled';
        job.cancelledAt = new Date().toISOString();
        job.cancellationReason = 'grocery_order_cancelled';
        cancelledDriverJob = job;
        return true;
      }
    },
    {
      collection: COLLECTION, fallbackFile: dataFile, fallbackValue: EMPTY_PRODUCTS,
      mutator: products => {
        if (!cancelledOrder) return true;
        if (!Array.isArray(products)) throw new Error('Grocery inventory storage is invalid.');
        for (const line of cancelledOrder.items || []) {
          const product = products.find(item => item.id === line.productId);
          if (product) { product.stock += Number(line.quantity || 0); product.updatedAt = new Date().toISOString(); }
        }
        return true;
      }
    }
  ]);
  return { outcome: outcomes[0], order: cancelledOrder, driverJob: cancelledDriverJob };
}

function hasDuplicateSku(products, providerId, sku, exceptId = null) {
  if (!sku) return false;
  const normalized = sku.toLocaleLowerCase();
  return products.some((item) =>
    item.providerId === providerId &&
    item.id !== exceptId &&
    String(item.sku || '').trim().toLocaleLowerCase() === normalized
  );
}


const PRODUCT_CATALOG = [
  { category:'Rice', unitGroup:'weight', unit:'kg', products:['Samba Rice','Keeri Samba Rice','Nadu Rice','Red Nadu Rice','White Nadu Rice','Red Raw Rice','White Raw Rice','Basmati Rice','Ponni Rice','Brown Rice'], sizes:[0.25,0.5,1,2,5,10,25] },
  { category:'Flour & Grains', unitGroup:'weight', unit:'kg', products:['Wheat Flour','Rice Flour','Kurakkan Flour','Ragi Flour','Corn Flour','Semolina','Oats'], sizes:[0.1,0.25,0.5,1,2,5] },
  { category:'Pulses & Legumes', unitGroup:'weight', unit:'kg', products:['Red Dhal','Green Gram','Chickpeas','Cowpea','Black Gram','Soy Beans','Peanuts'], sizes:[0.1,0.25,0.5,1,2,5] },
  { category:'Oil', unitGroup:'volume', unit:'L', products:['Coconut Oil','Vegetable Oil','Palm Oil','Olive Oil','Sesame Oil'], sizes:[0.1,0.25,0.5,1,2,5] },
  { category:'Sugar & Salt', unitGroup:'weight', unit:'kg', products:['White Sugar','Brown Sugar','Icing Sugar','Table Salt','Rock Salt'], sizes:[0.1,0.25,0.5,1,2,5] },
  { category:'Spices', unitGroup:'weight', unit:'g', products:['Chilli Powder','Turmeric Powder','Curry Powder','Pepper','Cumin','Cardamom','Cinnamon','Cloves','Mustard Seeds','Fenugreek'], sizes:[25,50,100,250,500] },
  { category:'Dairy', unitGroup:'volume', unit:'ml', products:['Fresh Milk','UHT Milk','Yoghurt Drink'], sizes:[100,180,200,500,1000] },
  { category:'Eggs', unitGroup:'count', unit:'piece', products:['Chicken Egg','Duck Egg'], sizes:[1,6,10,12,30] },
  { category:'Beverages', unitGroup:'volume', unit:'ml', products:['Bottled Water','Soft Drink','Fruit Juice','Tea','Coffee'], sizes:[200,250,330,500,1000,1500,2000] },
  { category:'Canned & Packaged', unitGroup:'count', unit:'can', products:['Canned Fish','Canned Beans','Canned Fruit'], sizes:[1,2,6] },
  { category:'Household', unitGroup:'count', unit:'piece', products:['Matchbox','Candles','Batteries','Soap','Toothpaste','Detergent','Dishwash Liquid','Tissue Pack'], sizes:[1,2,3,6,10,12] },
  { category:'Gas Cylinders', unitGroup:'gas', unit:'kg_cylinder', products:['Litro Gas Cylinder','Laugfs Gas Cylinder'], sizes:[2.3,5,12.5,37.5] }
];

export function registerGroceryRoutes(app, { requireAuth, broadcastEvent, getUsers, createGroceryOrderDeliveryJob, cancelGroceryOrderDeliveryJob, computeFoodDeliveryFee, isAdminAuthorized = () => false }) {
  app.get('/api/grocery/catalog', (_req,res) => res.json({catalog:PRODUCT_CATALOG, units:{weight:['g','kg'],volume:['ml','L'],count:['piece','pack','box','bottle','can','sachet','dozen','egg_tray'],length:['cm','m'],area:['sqft'],gas:['kg_cylinder']}, currency:'LKR'}));
  app.get('/api/grocery/delivery-quote', async (req, res) => {
    try {
      const providerId = typeof req.query.providerId === 'string' ? req.query.providerId.trim() : '';
      const provider = providerId ? await getUserById(providerId) : null;
      const shopCoords = provider && Number.isFinite(Number(provider.lat)) && Number.isFinite(Number(provider.lng))
        ? { lat: Number(provider.lat), lng: Number(provider.lng) }
        : null;
      const destLat = Number(req.query.destinationLat);
      const destLng = Number(req.query.destinationLng);
      const destCoords = Number.isFinite(destLat) && Number.isFinite(destLng) ? { lat: destLat, lng: destLng } : null;
      const quote = typeof computeFoodDeliveryFee === 'function'
        ? computeFoodDeliveryFee(shopCoords, destCoords)
        : { deliveryFee: Math.max(180, Math.round(Number(process.env.FOOD_DELIVERY_FEE_LKR || 200))), distanceKm: null, method: 'flat' };
      return res.json({ ...quote, currency: 'LKR' });
    } catch {
      return res.json({ deliveryFee: 200, distanceKm: null, method: 'flat', currency: 'LKR' });
    }
  });
  app.get('/api/grocery/products', async (req, res) => {
    try {
      const products = await getProducts();
      const providerId = typeof req.query.providerId === 'string' ? req.query.providerId : null;
      const visible = products.filter((product) =>
        product.isAvailable === true &&
        product.stock > 0 &&
        (!providerId || product.providerId === providerId)
      );
      res.setHeader('Cache-Control', 'public, max-age=2, stale-while-revalidate=10');
      res.json({ products: visible });
    } catch (error) {
      console.error('Load grocery products error:', error);
      res.status(500).json({ error: 'Could not load grocery products.' });
    }
  });

  app.get('/api/grocery/products/mine', requireAuth, async (req, res) => {
    if (!isGroceryProvider(req.user)) {
      return res.status(403).json({ error: 'Only approved Grocery Products providers can manage inventory.' });
    }

    try {
      const products = await getProducts();
      res.json({ products: products.filter((product) => product.providerId === req.user.id) });
    } catch (error) {
      console.error('Load provider grocery inventory error:', error);
      res.status(500).json({ error: 'Could not load your grocery inventory.' });
    }
  });

  app.post('/api/grocery/products', requireAuth, async (req, res) => {
    if (!isGroceryProvider(req.user)) {
      return res.status(403).json({ error: 'Only approved Grocery Products providers can manage inventory.' });
    }

    let product;
    try {
      product = cleanProduct(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    try {
      const item = await mutateProducts((products) => {
        if (hasDuplicateSku(products, req.user.id, product.sku)) {
          const error = new Error('A product with this SKU already exists in your inventory.');
          error.code = 'DUPLICATE_SKU';
          throw error;
        }

        const now = new Date().toISOString();
        const created = {
          ...product,
          id: `gprod-${crypto.randomUUID()}`,
          providerId: req.user.id,
          providerName: req.user.fullName,
          createdAt: now,
          updatedAt: now
        };
        products.unshift(created);
        return created;
      });

      broadcastEvent?.('grocery:product_updated', { productId: item.id, providerId: req.user.id, action: 'created' });
      return res.status(201).json({ product: item });
    } catch (error) {
      if (error.code === 'DUPLICATE_SKU') {
        return res.status(409).json({ error: error.message });
      }
      console.error('Create grocery product error:', error);
      return res.status(500).json({ error: 'Could not save product.' });
    }
  });

  app.put('/api/grocery/products/:id', requireAuth, async (req, res) => {
    if (!isGroceryProvider(req.user)) {
      return res.status(403).json({ error: 'Only approved Grocery Products providers can manage inventory.' });
    }

    let product;
    try {
      product = cleanProduct(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    try {
      const outcome = await mutateProducts((products) => {
        const index = products.findIndex((item) =>
          item.id === req.params.id && item.providerId === req.user.id
        );
        if (index < 0) return { notFound: true };

        if (hasDuplicateSku(products, req.user.id, product.sku, req.params.id)) {
          const error = new Error('A product with this SKU already exists in your inventory.');
          error.code = 'DUPLICATE_SKU';
          throw error;
        }

        products[index] = { ...products[index], ...product, updatedAt: new Date().toISOString() };
        return { product: products[index] };
      });

      if (outcome.notFound) return res.status(404).json({ error: 'Product not found.' });
      broadcastEvent?.('grocery:product_updated', { productId: outcome.product.id, providerId: req.user.id, action: 'updated' });
      return res.json({ product: outcome.product });
    } catch (error) {
      if (error.code === 'DUPLICATE_SKU') {
        return res.status(409).json({ error: error.message });
      }
      console.error('Update grocery product error:', error);
      return res.status(500).json({ error: 'Could not update product.' });
    }
  });

  app.delete('/api/grocery/products/:id', requireAuth, async (req, res) => {
    if (!isGroceryProvider(req.user)) {
      return res.status(403).json({ error: 'Only approved Grocery Products providers can manage inventory.' });
    }

    try {
      const outcome = await mutateProducts((products) => {
        const index = products.findIndex((item) =>
          item.id === req.params.id && item.providerId === req.user.id
        );
        if (index < 0) return { notFound: true };
        products.splice(index, 1);
        return { deleted: true };
      });

      if (outcome.notFound) return res.status(404).json({ error: 'Product not found.' });
      broadcastEvent?.('grocery:product_updated', { productId: req.params.id, providerId: req.user.id, action: 'deleted' });
      return res.json({ success: true });
    } catch (error) {
      console.error('Delete grocery product error:', error);
      return res.status(500).json({ error: 'Could not delete product.' });
    }
  });

  app.post('/api/grocery/orders', requireAuth, async (req, res) => {
    if (req.user?.accountType !== 'customer' || req.user?.status !== 'active') return res.status(403).json({ error: 'An active customer account is required.' });
    const requestedPaymentMethod = String(req.body?.paymentMethod || 'cash_on_delivery').trim().toLowerCase();
    if (!['cash', 'cash_on_delivery'].includes(requestedPaymentMethod)) return res.status(400).json({ error: 'ARY Services currently accepts cash on delivery only. Card and online payments are disabled.' });
    const lines = Array.isArray(req.body?.items) ? req.body.items : [];
    const deliveryAddress = String(req.body?.deliveryAddress || '').trim().slice(0, 500);
    const phone = String(req.body?.phone || req.user.phone || '').trim().slice(0, 30);
    if (!lines.length || lines.length > 40 || !deliveryAddress || !phone) return res.status(400).json({ error: 'Add products, a delivery address and a contact number.' });
    const quantities = new Map();
    for (const line of lines) {
      const productId = String(line?.productId || '').trim(), quantity = Number(line?.quantity);
      if (!productId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) return res.status(400).json({ error: 'Each cart item needs a valid product and whole-number quantity.' });
      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
    }
    if ([...quantities.values()].some(quantity => quantity > 100)) return res.status(400).json({ error: 'Maximum quantity per product is 100.' });
    let order = null;
    try {
      const snapshotProducts = await readPersistentState(COLLECTION, dataFile, EMPTY_PRODUCTS);
      const firstMatchProduct = Array.isArray(snapshotProducts)
        ? snapshotProducts.find(item => quantities.has(item.id) && item.isAvailable === true)
        : null;
      const shopProvider = firstMatchProduct?.providerId ? await getUserById(firstMatchProduct.providerId) : null;
      const shopCoords = shopProvider && Number.isFinite(Number(shopProvider.lat)) && Number.isFinite(Number(shopProvider.lng))
        ? { lat: Number(shopProvider.lat), lng: Number(shopProvider.lng) }
        : null;
      const destLatNum = Number(req.body?.destinationLat);
      const destLngNum = Number(req.body?.destinationLng);
      const destCoords = Number.isFinite(destLatNum) && Number.isFinite(destLngNum) ? { lat: destLatNum, lng: destLngNum } : null;
      const deliveryQuote = typeof computeFoodDeliveryFee === 'function'
        ? computeFoodDeliveryFee(shopCoords, destCoords)
        : { deliveryFee: Math.max(180, Math.round(Number(process.env.FOOD_DELIVERY_FEE_LKR || 200))), distanceKm: null };
      const resolvedDeliveryFee = Number(deliveryQuote.deliveryFee || 200);
      const preliminaryTotal = Array.isArray(snapshotProducts)
        ? [...quantities].reduce((sum, [productId, quantity]) => {
            const p = snapshotProducts.find(item => item.id === productId && item.isAvailable === true);
            return p ? sum + Number((p.price * quantity).toFixed(2)) : sum;
          }, 0)
        : 0;
      // Resolve launch commission outside mutatePersistentStates so storage mutex cannot deadlock.
      const preCommission = preliminaryTotal > 0
        ? await calculateCommission({ amount: Math.round(preliminaryTotal), source: 'grocery' })
        : { rate: 0, category: 'grocery', fee: 0, providerNet: 0, campaign: null };

      // Reserve stock and persist the order together. A crash cannot leave stock
      // decremented without the corresponding customer order in PostgreSQL.
      await mutatePersistentStates([
        {
          collection: COLLECTION,
          fallbackFile: dataFile,
          fallbackValue: EMPTY_PRODUCTS,
          mutator: products => {
            if (!Array.isArray(products)) throw new Error('Grocery inventory storage is invalid.');
            const selected = [...quantities].map(([productId, quantity]) => {
              const product = products.find(item => item.id === productId && item.isAvailable === true);
              if (!product) throw new Error('A product is no longer available. Refresh your cart.');
              if (product.stock < quantity) throw new Error('Not enough stock for ' + product.name + '. Available: ' + product.stock + '.');
              return { product, quantity };
            });
            const providerIds = [...new Set(selected.map(item => item.product.providerId))];
            if (providerIds.length !== 1) throw new Error('Please place separate orders for products from different shops.');
            const items = selected.map(({ product, quantity }) => ({
              productId: product.id, name: product.name, brand: product.brand, category: product.category,
              unit: product.unit, packSize: product.packSize, quantity, unitPrice: product.price,
              lineTotal: Number((product.price * quantity).toFixed(2))
            }));
            const subtotal = Number(items.reduce((sum, item) => sum + item.lineTotal, 0).toFixed(2));
            const total = Number((subtotal + resolvedDeliveryFee).toFixed(2));
            const fee = subtotal > 0 ? Math.round((Math.round(subtotal) * preCommission.rate) / 100) : 0;
            const commission = {
              rate: subtotal > 0 ? preCommission.rate : 0,
              category: 'grocery',
              fee,
              providerNet: Math.max(0, Math.round(subtotal) - fee),
              campaign: subtotal > 0 ? preCommission.campaign : null
            };
            selected.forEach(({ product, quantity }) => {
              product.stock -= quantity;
              product.updatedAt = new Date().toISOString();
            });
            const now = new Date().toISOString();
            order = {
              id: 'gord-' + crypto.randomUUID(), customerId: req.user.id, customerName: req.user.fullName,
              customerPhone: phone, providerId: providerIds[0], providerName: selected[0].product.providerName,
              items, subtotal, deliveryFee: resolvedDeliveryFee, total, currency: 'LKR', deliveryAddress,
              platformFeeRate: Number((commission.rate / 100).toFixed(4)),
              commissionRate: commission.rate, commissionCategory: commission.category,
              platformFee: commission.fee, platformFeeDue: 0, providerPayout: commission.providerNet,
              providerNetAmount: commission.providerNet,
              commissionCampaign: commission.campaign, commissionPayer: 'provider',
              notes: String(req.body?.notes || '').trim().slice(0, 500),
              paymentMethod: 'cash_on_delivery', paymentStatus: 'unpaid', cashCollectionStatus: 'pending',
              status: 'pending', statusHistory: [{ status: 'pending', at: now, by: req.user.id }],
              createdAt: now, updatedAt: now, deliveryStatus: 'pending_dispatch',
              destinationLat: destCoords?.lat ?? null,
              destinationLng: destCoords?.lng ?? null
            };
            return true;
          }
        },
        {
          collection: 'grocery_orders',
          fallbackFile: ordersFile,
          fallbackValue: EMPTY_ORDERS,
          mutator: stored => {
            if (!Array.isArray(stored)) throw new Error('Grocery order storage is invalid.');
            if (!order) throw new Error('Grocery order could not be created.');
            stored.unshift(order);
            return true;
          }
        }
      ]);
      try {
        const loadedProvider = await getUserById(order.providerId);
        const provider = loadedProvider && loadedProvider.accountType === 'provider' && loadedProvider.status === 'active'
          ? loadedProvider
          : null;
        const dispatch = await createGroceryOrderDeliveryJob(order, provider);
        if (dispatch.available) {
          order = await mutatePersistentState('grocery_orders', ordersFile, EMPTY_ORDERS, stored => {
            const saved = stored.find(item => item.id === order.id);
            if (!saved) return order;
            saved.deliveryJobId = dispatch.job.id;
            saved.deliveryStatus = 'driver_requested';
            saved.deliveryPickupPin = dispatch.pickupPin;
            saved.deliveryPin = dispatch.deliveryPin;
            saved.updatedAt = new Date().toISOString();
            return saved;
          });
          broadcastEvent('driver:job_created', { job: dispatch.job, customerId: order.customerId, driverId: null });
        } else {
          order = await mutatePersistentState('grocery_orders', ordersFile, EMPTY_ORDERS, stored => {
            const saved = stored.find(item => item.id === order.id);
            if (!saved) return order;
            saved.deliveryStatus = dispatch.reason === 'provider_address_missing' ? 'shop_address_required' : 'dispatch_unavailable';
            saved.updatedAt = new Date().toISOString();
            return saved;
          });
        }
      } catch (dispatchError) {
        console.error('Grocery delivery dispatch failed:', dispatchError);
        order = await mutatePersistentState('grocery_orders', ordersFile, EMPTY_ORDERS, stored => {
          const saved = stored.find(item => item.id === order.id);
          if (!saved) return order;
          saved.deliveryStatus = 'dispatch_unavailable';
          saved.updatedAt = new Date().toISOString();
          return saved;
        });
      }
      broadcastEvent('grocery:order_created', { orderId: order.id, providerId: order.providerId, customerId: order.customerId });
      const { deliveryPickupPin: _hiddenPickupPin, ...customerOrder } = order;
      return res.status(201).json({ order: customerOrder, message: order.deliveryStatus === 'driver_requested' ? 'Order placed and delivery driver requested. Pay cash on delivery.' : 'Order placed. The shop must confirm its pickup address before a driver can be requested. Pay cash on delivery.' });
    } catch (error) {
      return res.status(409).json({ error: error.message || 'Could not place grocery order.' });
    }
  });
  app.get('/api/grocery/orders/mine', requireAuth, async (req, res) => {
    if (req.user?.accountType !== 'customer') return res.status(403).json({ error: 'Customer account required.' });
    const orders = await readPersistentState('grocery_orders', ordersFile, EMPTY_ORDERS);
    return res.json({
      orders: orders
        .filter(order => order.customerId === req.user.id)
        .map(({ deliveryPickupPin, deliveryPin, ...order }) => (
          ['delivered', 'cancelled', 'rejected'].includes(order.status) || order.deliveryStatus === 'delivered'
            ? order
            : { ...order, ...(deliveryPin ? { deliveryPin } : {}) }
        )),
    });
  });
  app.get('/api/grocery/orders/provider', requireAuth, async (req, res) => {
    if (!isGroceryProvider(req.user)) return res.status(403).json({ error: 'Approved Grocery Products provider required.' });
    const orders = await readPersistentState('grocery_orders', ordersFile, EMPTY_ORDERS);
    return res.json({
      orders: orders
        .filter(order => order.providerId === req.user.id)
        .map(({ deliveryPickupPin, deliveryPin, ...order }) => (
          ['delivered', 'cancelled', 'rejected'].includes(order.status) || ['picked_up', 'in_transit', 'delivered'].includes(order.deliveryStatus)
            ? order
            : { ...order, ...(deliveryPickupPin ? { deliveryPickupPin } : {}) }
        )),
    });
  });
  app.post('/api/grocery/orders/:id/cash-payment', requireAuth, async (req, res) => {
    if (!isGroceryProvider(req.user)) return res.status(403).json({ error: 'Only the assigned Grocery Products provider can record pickup cash.' });
    const receivedAmount = Number(req.body?.amount);
    const result = await mutatePersistentState('grocery_orders', ordersFile, EMPTY_ORDERS, stored => {
      const order = stored.find(item => item.id === req.params.id && item.providerId === req.user.id);
      if (!order) return { missing: true };
      if (order.deliveryJobId) return { conflict: 'This order has a driver assigned. The driver must confirm cash at delivery.' };
      if (order.status !== 'ready_for_pickup') return { conflict: 'The order must be ready for customer pickup before cash can be recorded.' };
      if (!Number.isFinite(receivedAmount) || receivedAmount <= 0 || Number(receivedAmount.toFixed(2)) !== Number(Number(order.total).toFixed(2))) return { invalidAmount: true, expected: Number(order.total) };
      if (order.paymentStatus === 'cash_collected') return { order, alreadyCollected: true };
      const now = new Date().toISOString();
      const collectedGross = Number(receivedAmount.toFixed(2));
      const hasPresetCommission = Number.isFinite(Number(order.platformFee)) && Number(order.platformFee) > 0;
      const platformFee = hasPresetCommission ? Number(order.platformFee) : Math.round(collectedGross * 0.10);
      const providerPayout = Math.max(0, Number((collectedGross - platformFee).toFixed(2)));
      order.paymentMethod = 'cash_on_delivery';
      order.paymentStatus = 'cash_collected';
      order.cashCollectionStatus = 'collected';
      order.cashCollectedAmount = collectedGross;
      order.platformFeeRate = hasPresetCommission && Number(order.commissionRate) > 0 ? Number((Number(order.commissionRate) / 100).toFixed(4)) : 0.10;
      order.platformFee = platformFee;
      order.platformFeeDue = platformFee;
      order.providerPayout = providerPayout;
      order.providerNetCash = providerPayout;
      order.cashCollectedAt = now;
      order.cashCollectedBy = req.user.id;
      order.status = 'delivered';
      order.deliveryStatus = 'customer_pickup';
      order.updatedAt = now;
      order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
      order.statusHistory.push({ status: 'delivered', deliveryStatus: 'customer_pickup', paymentStatus: 'cash_collected', at: now, by: req.user.id });
      return { order };
    });
    if (result.missing) return res.status(404).json({ error: 'Order not found.' });
    if (result.conflict) return res.status(409).json({ error: result.conflict });
    if (result.invalidAmount) return res.status(400).json({ error: `Cash received must exactly match the order total of LKR ${Number(result.expected || 0).toLocaleString('en-LK')}.` });
    broadcastEvent('grocery:order_updated', { orderId: result.order.id, providerId: result.order.providerId, customerId: result.order.customerId, status: result.order.status, paymentStatus: result.order.paymentStatus });
    return res.json({ order: result.order, message: result.alreadyCollected ? 'Cash was already recorded for this order.' : 'Customer pickup and cash payment recorded.' });
  });

  app.get('/api/grocery/orders/admin', requireAuth, async (req, res) => {
    if (req.user?.accountType !== 'admin' || !isAdminAuthorized(req.user)) return res.status(403).json({ error: 'Super Admin access required.' });
    const orders = await readPersistentState('grocery_orders', ordersFile, EMPTY_ORDERS);
    return res.json({ orders: orders.map(({ deliveryPickupPin, deliveryPin, ...order }) => order) });
  });
  app.patch('/api/grocery/orders/:id/cancel', requireAuth, async (req, res) => {
    if (req.user?.accountType !== 'customer') return res.status(403).json({ error: 'Customer account required.' });
    let result;
    try {
      result = await cancelOrderAndRestoreStock({
        orderId: req.params.id, actorId: req.user.id,
        canCancel: order => order.customerId === req.user.id,
        allowedStatuses: ['pending', 'accepted', 'preparing', 'ready_for_pickup']
      });
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: error.message });
      throw error;
    }
    if (result.outcome?.missing) return res.status(404).json({ error: 'Order not found.' });
    if (result.outcome?.conflict) return res.status(409).json({ error: result.outcome.conflict });
    const order = result.order;
    if (result.driverJob) broadcastEvent('driver:job_updated', { customerId: order.customerId, driverId: null, job: { id: result.driverJob.id, status: 'cancelled', serviceType: 'food_delivery', customerId: order.customerId } });
    broadcastEvent('grocery:order_updated', { orderId: order.id, providerId: order.providerId, customerId: order.customerId, status: order.status });
    return res.json({ order, message: 'Grocery order cancelled and stock restored.' });
  });

  app.patch('/api/grocery/orders/:id/status', requireAuth, async (req, res) => {
    const next = String(req.body?.status || '');
    if (!['accepted', 'preparing', 'ready_for_pickup', 'cancelled'].includes(next)) return res.status(400).json({ error: 'Invalid grocery order status.' });
    const isAdmin = req.user?.accountType === 'admin' && isAdminAuthorized(req.user), isProvider = isGroceryProvider(req.user);
    if (req.user?.accountType === 'admin' && !isAdmin) return res.status(403).json({ error: 'Super Admin access required.' });
    if (!isAdmin && !isProvider) return res.status(403).json({ error: 'Shop provider or Admin access required.' });
    if (next === 'cancelled') {
      let result;
      try {
        result = await cancelOrderAndRestoreStock({
          orderId: req.params.id, actorId: req.user.id,
          canCancel: order => isAdmin || order.providerId === req.user.id,
          allowedStatuses: ['pending', 'accepted']
        });
      } catch (error) {
        if (error.status === 409) return res.status(409).json({ error: error.message });
        throw error;
      }
      if (result.outcome?.missing) return res.status(404).json({ error: 'Order not found.' });
      if (result.outcome?.conflict) return res.status(409).json({ error: result.outcome.conflict });
      const order = result.order;
      if (result.driverJob) broadcastEvent('driver:job_updated', { customerId: order.customerId, driverId: null, job: { id: result.driverJob.id, status: 'cancelled', serviceType: 'food_delivery', customerId: order.customerId } });
      broadcastEvent('grocery:order_updated', { orderId: order.id, providerId: order.providerId, customerId: order.customerId, status: order.status });
      return res.json({ order });
    }
    const result = await mutatePersistentState('grocery_orders', ordersFile, EMPTY_ORDERS, stored => {
      const order = stored.find(item => item.id === req.params.id && (isAdmin || item.providerId === req.user.id));
      if (!order) return { missing: true };
      const transitions = { pending: ['accepted'], accepted: ['preparing'], preparing: ['ready_for_pickup'], ready_for_pickup: ['delivered'], delivered: [] };
      if (!transitions[order.status]?.includes(next)) return { invalid: true };
      order.status = next; if (next === 'cancelled') order.deliveryStatus = 'cancelled'; order.updatedAt = new Date().toISOString(); order.statusHistory.push({ status: next, at: order.updatedAt, by: req.user.id });
      return { order };
    });
    if (result.missing) return res.status(404).json({ error: 'Order not found.' });
    if (result.invalid) return res.status(409).json({ error: 'That order status transition is not allowed.' });
    if (next === 'cancelled') await mutateProducts(products => { for (const line of result.order.items) { const product = products.find(item => item.id === line.productId); if (product) { product.stock += line.quantity; product.updatedAt = new Date().toISOString(); } } return true; });
    broadcastEvent('grocery:order_updated', { orderId: result.order.id, providerId: result.order.providerId, customerId: result.order.customerId, status: result.order.status });
    if (next === 'ready_for_pickup' && result.order.deliveryJobId) broadcastEvent('driver:job_created', { customerId: result.order.customerId, driverId: null, job: { id: result.order.deliveryJobId, serviceType: 'food_delivery', orderReference: result.order.id, customerId: result.order.customerId } });
    return res.json({ order: result.order });
  });


}
