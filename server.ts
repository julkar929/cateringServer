import 'dotenv/config';
import { authHandler, initAuth, profileFromRequest } from './server/auth.ts';
import { connectDb, reloadStore, saveStore } from './server/db.ts';
import { registerCallbacks, startPayment } from './server/sslcommerz.ts';
import express, { type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  clearSessionCookie,
  extractTokenFromRequest,
  generateSafeId,
  hashPassword,
  sanitizeImageUrl,
  setSessionCookie,
  signJwt,
  verifyCsrfOrigin,
  verifyJwt,
  verifyPassword,
  type AuthenticatedRequest,
} from './server/security.ts';
import { HERO_BANNER_IMAGE, store } from './server/store.ts';
import { runCaterProAssistant } from './server/gemini.ts';
import type { BookingStatus, CateringPackage, FoodCategory, MenuItem, UserRole } from './shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

let ready: Promise<void> | undefined;
let turn: Promise<void> = Promise.resolve();
app.use(async (req, res, next) => {
  try {
    ready ??= connectDb().then(initAuth).catch((err) => { ready = undefined; throw err; });
    await ready;
    if (req.path.startsWith('/api/ba/')) return next(); // Better Auth reads MongoDB itself
    // One request at a time per instance, so a reload cannot overwrite a change in progress.
    const previous = turn;
    let done!: () => void;
    turn = new Promise<void>((resolve) => { done = resolve; });
    res.once('close', () => void previous.then(done));
    await previous;
    await reloadStore();
    next();
  } catch (err) {
    console.error('[startup]', (err as Error).message);
    res.status(500).json({ error: 'Server is not ready. Please try again.' });
  }
});
const PORT = Number(process.env.PORT) || 5000;
const IS_PROD = process.env.NODE_ENV === 'production';

app.set('trust proxy', 1);
app.all('/api/ba/*', (req, res) => authHandler(req, res));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Basic security headers compatible with embedded preview iframe
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

registerCallbacks(app);

// Persist changes to MongoDB before confirming any write.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET') {
    const send = res.json.bind(res);
    res.json = (body) => {
      saveStore().then(() => send(body), () => {
        res.status(500);
        send({ error: 'Could not save your change. Please try again.' });
      });
      return res;
    };
  }
  next();
});

// Verify CSRF origin/header on mutating API routes
app.use('/api', verifyCsrfOrigin);

// Optional auth parser for public routes that enhance responses when logged in
async function attachUserIfPresent(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const user = await profileFromRequest(req).catch(() => null);
  if (user) req.user = { id: user.id, email: user.email, role: user.role, name: user.name };
  next();
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const user = await profileFromRequest(req).catch(() => null);
  if (!user) {
    res.status(401).json({ error: 'Please sign in to continue.' });
    return;
  }
  if (user) req.user = { id: user.id, email: user.email, role: user.role, name: user.name };
  next();
}

function requireRole(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission to access this resource.' });
      return;
    }
    next();
  };
}

function getZodError(err: z.ZodError): string {
  return err.issues.map((issue) => issue.message).join(' ');
}

// Validation schemas
const registerSchema = z.object({
  name: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(80),
  email: z.string().trim().email('Please enter a valid email address.').max(120),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(100),
  phone: z.string().trim().max(30).optional(),
  address: z.string().trim().max(180).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
});

const menuItemSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, 'Menu item name is required.').max(80),
  description: z.string().trim().min(3, 'Short description is required.').max(240),
  category: z.enum(['Appetizer', 'Main Course', 'Side Dish', 'Dessert', 'Beverage']),
  imageUrl: z.string().trim().max(400).optional(),
});

const packageSchema = z.object({
  name: z.string().trim().min(3, 'Package name must be at least 3 characters.').max(100),
  description: z.string().trim().min(10, 'Package description must be at least 10 characters.').max(800),
  categoryId: z.string().trim().min(1, 'Please select a catering category.'),
  imageUrl: z.string().trim().max(500).optional(),
  pricePerPerson: z.coerce.number().int().min(100, 'Price must be at least 100 BDT.').max(50000),
  minGuests: z.coerce.number().int().min(5, 'Minimum guests must be at least 5.').max(5000),
  additionalInfo: z.string().trim().max(500).optional(),
  featured: z.boolean().optional(),
  isPublished: z.boolean().optional(),
  menuItems: z.array(menuItemSchema).min(1, 'Add at least one menu item to the package.'),
});

const bookingCreateSchema = z.object({
  packageId: z.string().trim().min(1),
  guestCount: z.coerce.number().int().min(1, 'Guest count must be positive.').max(10000),
  eventType: z.string().trim().min(2, 'Event type is required.').max(80),
  eventDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please choose a valid date (YYYY-MM-DD).'),
  eventLocation: z.string().trim().min(5, 'Please provide the full event venue or address.').max(240),
  customerPhone: z.string().trim().min(7, 'Please provide a contact phone number.').max(30),
  specialInstructions: z.string().trim().max(600).optional(),
});

// Helper: safe default image by category name
function defaultImageForCategory(categoryName: string): string {
  const lower = categoryName.toLowerCase();
  if (lower.includes('wedding')) return '/src/assets/images/pkg_wedding_feast_1798657806420.jpg';
  if (lower.includes('corporate')) return '/src/assets/images/pkg_corporate_executive_1798657807950.jpg';
  if (lower.includes('birthday')) return '/src/assets/images/pkg_birthday_celebration_1798657809854.jpg';
  if (lower.includes('outdoor') || lower.includes('bbq')) return '/src/assets/images/pkg_outdoor_bbq_1798657806198.jpg';
  return '/src/assets/images/pkg_family_gathering_1798657807116.jpg';
}

// ---------- AUTH ROUTES ----------

app.get('/api/auth/status', (_req, res) => {
  res.json({
    adminSetupRequired: store.isAdminSetupRequired(),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  });
});

app.get('/api/auth/me', async (req, res) => {
  const user: any = await profileFromRequest(req).catch(() => null);
  if (!user) return void res.json({ user: null });
  const { passwordHash, authId, ...safe } = user;
  res.json({ user: safe });
});





app.patch('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    phone: z.string().trim().max(30).optional(),
    address: z.string().trim().max(180).optional(),
    avatarUrl: z.string().trim().max(400).optional(),
    businessName: z.string().trim().max(100).optional(),
    businessDescription: z.string().trim().max(500).optional(),
    businessImage: z.string().trim().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const user = store.findUserById(req.user!.id);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (parsed.data.name !== undefined) user.name = parsed.data.name;
  if (parsed.data.phone !== undefined) user.phone = parsed.data.phone;
  if (parsed.data.address !== undefined) user.address = parsed.data.address;
  if (parsed.data.avatarUrl !== undefined) user.avatarUrl = sanitizeImageUrl(parsed.data.avatarUrl);
  if (user.role === 'manager') {
    if (parsed.data.businessName !== undefined) user.businessName = parsed.data.businessName;
    if (parsed.data.businessDescription !== undefined) user.businessDescription = parsed.data.businessDescription;
    if (parsed.data.businessImage !== undefined) user.businessImage = sanitizeImageUrl(parsed.data.businessImage);
    // Keep manager business metadata synchronized on packages
    store.packages.forEach((pkg) => {
      if (pkg.managerId === user.id) {
        pkg.managerName = user.name;
        pkg.businessName = user.businessName || user.name;
        pkg.businessAddress = user.address;
        pkg.businessPhone = user.phone;
      }
    });
  }
  res.json({ user: store.getSafeUser(user) });
});

// ---------- PUBLIC DISCOVERY ROUTES ----------

app.get('/api/home', (_req, res) => {
  const featuredPackages = store.queryPackages({ sort: 'featured', page: 1, limit: 6 }).items;
  const stats = {
    publishedPackages: store.packages.filter((p) => p.isPublished).length,
    verifiedPartners: store.users.filter((u) => u.role === 'manager' && u.isActive).length,
    completedEvents: store.bookings.filter((b) => b.status === 'completed').length,
    totalGuestsServed: store.bookings
      .filter((b) => b.status === 'completed')
      .reduce((sum, b) => sum + b.guestCount, 0),
  };
  res.json({
    heroImage: HERO_BANNER_IMAGE,
    featuredPackages,
    categories: store.categories,
    reviews: store.reviews.slice(0, 6),
    stats,
  });
});

app.get('/api/categories', (_req, res) => {
  const enriched = store.categories.map((cat) => ({
    ...cat,
    packageCount: store.packages.filter((p) => p.isPublished && p.categoryId === cat.id).length,
  }));
  res.json({ items: enriched });
});

// Challenge 1: Backend Search, Filter, Sort, Pagination
app.get('/api/packages', (req, res) => {
  const result = store.queryPackages({
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    category: typeof req.query.category === 'string' ? req.query.category : undefined,
    minPrice: req.query.minPrice ? Number(req.query.minPrice) : undefined,
    maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
    sort:
      typeof req.query.sort === 'string' &&
      ['price_asc', 'price_desc', 'newest', 'featured'].includes(req.query.sort)
        ? (req.query.sort as 'price_asc' | 'price_desc' | 'newest' | 'featured')
        : 'featured',
    page: req.query.page ? Number(req.query.page) : 1,
    limit: req.query.limit ? Number(req.query.limit) : 6,
  });
  res.json(result);
});

app.get('/api/packages/:id', attachUserIfPresent, (req: AuthenticatedRequest, res) => {
  const pkg = store.packages.find((p) => p.id === req.params.id);
  if (!pkg) {
    res.status(404).json({ error: 'Catering package not found.' });
    return;
  }
  if (
    !pkg.isPublished &&
    (!req.user || (req.user.role !== 'admin' && req.user.id !== pkg.managerId))
  ) {
    res.status(404).json({ error: 'Catering package not found.' });
    return;
  }
  const reviews = store.reviews.filter((r) => r.packageId === pkg.id);
  const manager = store.findUserById(pkg.managerId);
  res.json({
    package: pkg,
    reviews,
    partner: manager
      ? {
          businessName: manager.businessName || manager.name,
          managerName: manager.name,
          description: manager.businessDescription || 'Verified catering partner on CaterPro.',
          address: manager.address || 'Dhaka, Bangladesh',
          phone: manager.phone || '',
        }
      : null,
  });
});

app.get('/api/reviews', (_req, res) => {
  res.json({ items: store.reviews });
});

app.post('/api/contact', (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2, 'Please provide your name.').max(80),
    email: z.string().trim().email('Please provide a valid email.'),
    eventType: z.string().trim().min(2).max(80),
    message: z.string().trim().min(10, 'Message must be at least 10 characters.').max(1000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const record = {
    id: generateSafeId('msg'),
    ...parsed.data,
    createdAt: new Date().toISOString(),
  };
  store.contactMessages.unshift(record);
  res.status(201).json({ ok: true, message: 'Thank you. Our events team will reply within one business day.' });
});

// ---------- WISHLIST & NOTIFICATIONS ----------

app.get('/api/wishlist', requireAuth, (req: AuthenticatedRequest, res) => {
  const set = store.wishlists.get(req.user!.id) || new Set<string>();
  const items = store.packages.filter((p) => set.has(p.id) && p.isPublished);
  res.json({ ids: Array.from(set), items });
});

app.post('/api/wishlist/:packageId', requireAuth, (req: AuthenticatedRequest, res) => {
  const pkg = store.packages.find((p) => p.id === req.params.packageId && p.isPublished);
  if (!pkg) {
    res.status(404).json({ error: 'Package not found.' });
    return;
  }
  let set = store.wishlists.get(req.user!.id);
  if (!set) {
    set = new Set<string>();
    store.wishlists.set(req.user!.id, set);
  }
  let saved = false;
  if (set.has(pkg.id)) {
    set.delete(pkg.id);
  } else {
    set.add(pkg.id);
    saved = true;
  }
  res.json({ saved, ids: Array.from(set) });
});

app.get('/api/notifications', requireAuth, (req: AuthenticatedRequest, res) => {
  const items = store.notifications.filter((n) => n.userId === req.user!.id).slice(0, 20);
  res.json({ items, unreadCount: items.filter((n) => !n.read).length });
});

app.post('/api/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res) => {
  store.notifications.forEach((n) => {
    if (n.userId === req.user!.id) n.read = true;
  });
  res.json({ ok: true });
});

// ---------- BOOKINGS WORKFLOW ----------

app.get('/api/bookings', requireAuth, (req: AuthenticatedRequest, res) => {
  let pool = store.bookings;
  if (req.user!.role === 'customer') {
    pool = pool.filter((b) => b.customerId === req.user!.id);
  } else if (req.user!.role === 'manager') {
    pool = pool.filter((b) => b.managerId === req.user!.id);
  }
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (statusFilter && statusFilter !== 'all') {
    pool = pool.filter((b) => b.status === statusFilter);
  }
  const paymentFilter = typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus : undefined;
  if (paymentFilter && paymentFilter !== 'all') {
    pool = pool.filter((b) =>
      paymentFilter === 'awaiting'
        ? b.status === 'completed' && b.paymentStatus !== 'paid'
        : b.paymentStatus === paymentFilter,
    );
  }
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  if (search) {
    pool = pool.filter(
      (b) =>
        b.customerName.toLowerCase().includes(search) ||
        b.packageName.toLowerCase().includes(search) ||
        b.bookingCode.toLowerCase().includes(search),
    );
  }
  res.json({ items: pool });
});

app.get('/api/bookings/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) {
    res.status(404).json({ error: 'Booking not found.' });
    return;
  }
  if (
    req.user!.role !== 'admin' &&
    booking.customerId !== req.user!.id &&
    booking.managerId !== req.user!.id
  ) {
    res.status(403).json({ error: 'You do not have access to this booking.' });
    return;
  }
  const transaction = store.transactions.find((t) => t.bookingId === booking.id) || null;
  const review = store.reviews.find((r) => r.bookingId === booking.id) || null;
  res.json({ booking, transaction, review });
});

app.post('/api/bookings', requireAuth, requireRole('customer'), (req: AuthenticatedRequest, res) => {
  const parsed = bookingCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const { packageId, guestCount, eventType, eventDate, eventLocation, customerPhone, specialInstructions } =
    parsed.data;
  const pkg = store.packages.find((p) => p.id === packageId && p.isPublished);
  if (!pkg) {
    res.status(404).json({ error: 'Selected catering package is unavailable.' });
    return;
  }
  if (guestCount < pkg.minGuests) {
    res.status(400).json({
      error: `This package requires a minimum of ${pkg.minGuests} guests.`,
    });
    return;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const chosen = new Date(`${eventDate}T00:00:00`);
  if (Number.isNaN(chosen.getTime()) || chosen < today) {
    res.status(400).json({ error: 'Please select an upcoming event date.' });
    return;
  }
  const customer = store.findUserById(req.user!.id)!;
  const booking = store.createBookingRecord({
    customer,
    pkg,
    guestCount,
    eventType,
    eventDate,
    eventLocation,
    customerPhone,
    specialInstructions: specialInstructions || '',
  });
  res.status(201).json({ booking });
});

app.post('/api/bookings/:id/cancel', requireAuth, requireRole('customer'), (req: AuthenticatedRequest, res) => {
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) {
    res.status(404).json({ error: 'Booking not found.' });
    return;
  }
  if (booking.customerId !== req.user!.id) {
    res.status(403).json({ error: 'You can only cancel your own bookings.' });
    return;
  }
  if (booking.status !== 'pending') {
    res.status(400).json({ error: 'Only pending booking requests can be cancelled.' });
    return;
  }
  const now = new Date().toISOString();
  booking.status = 'cancelled';
  booking.updatedAt = now;
  booking.timeline.push({
    status: 'cancelled',
    note: 'Cancelled by customer prior to confirmation.',
    timestamp: now,
    actorRole: 'customer',
  });
  res.json({ booking });
});

app.post('/api/bookings/:id/decision', requireAuth, requireRole('manager'), (req: AuthenticatedRequest, res) => {
  const schema = z.object({ decision: z.enum(['accept', 'reject']), note: z.string().trim().max(300).optional() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) {
    res.status(404).json({ error: 'Booking not found.' });
    return;
  }
  if (booking.managerId !== req.user!.id) {
    res.status(403).json({ error: 'You can only manage bookings for your own packages.' });
    return;
  }
  if (booking.status !== 'pending') {
    res.status(400).json({ error: 'Only pending booking requests can be accepted or rejected.' });
    return;
  }
  const now = new Date().toISOString();
  const nextStatus: BookingStatus = parsed.data.decision === 'accept' ? 'confirmed' : 'rejected';
  booking.status = nextStatus;
  booking.updatedAt = now;
  booking.timeline.push({
    status: nextStatus,
    note:
      parsed.data.note ||
      (nextStatus === 'confirmed'
        ? 'Booking confirmed. No upfront payment required.'
        : 'Request declined due to schedule unavailability.'),
    timestamp: now,
    actorRole: 'manager',
  });
  store.createNotification(
    booking.customerId,
    nextStatus === 'confirmed' ? 'Booking confirmed' : 'Booking declined',
    nextStatus === 'confirmed'
      ? `${booking.businessName} confirmed ${booking.bookingCode}. You will pay after the event completes.`
      : `${booking.businessName} was unable to accept ${booking.bookingCode}.`,
    nextStatus === 'confirmed' ? 'success' : 'warning',
    `/dashboard/customer/bookings/${booking.id}`,
  );
  res.json({ booking });
});

const ALLOWED_TRANSITIONS: Record<string, BookingStatus[]> = {
  confirmed: ['preparation'],
  preparation: ['in_progress'],
  in_progress: ['completed'],
};

app.post('/api/bookings/:id/status', requireAuth, requireRole('manager'), (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    status: z.enum(['preparation', 'in_progress', 'completed']),
    note: z.string().trim().max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) {
    res.status(404).json({ error: 'Booking not found.' });
    return;
  }
  if (booking.managerId !== req.user!.id) {
    res.status(403).json({ error: 'You can only update events for your own bookings.' });
    return;
  }
  const allowed = ALLOWED_TRANSITIONS[booking.status] || [];
  if (!allowed.includes(parsed.data.status)) {
    res.status(400).json({
      error: `Invalid workflow transition from ${booking.status} to ${parsed.data.status}.`,
    });
    return;
  }
  const now = new Date().toISOString();
  booking.status = parsed.data.status;
  booking.updatedAt = now;
  const defaultNotes: Record<string, string> = {
    preparation: 'Kitchen prep and staffing schedule finalized.',
    in_progress: 'Catering service is actively underway at the venue.',
    completed: 'Event service delivered. Full payment is now open for the customer.',
  };
  booking.timeline.push({
    status: parsed.data.status,
    note: parsed.data.note || defaultNotes[parsed.data.status],
    timestamp: now,
    actorRole: 'manager',
  });
  store.createNotification(
    booking.customerId,
    parsed.data.status === 'completed' ? 'Event completed — payment ready' : 'Event status updated',
    parsed.data.status === 'completed'
      ? `${booking.bookingCode} is marked Completed. Please submit full payment of ${booking.totalAmount.toLocaleString()} BDT.`
      : `${booking.bookingCode} moved to ${parsed.data.status.replace('_', ' ')}.`,
    parsed.data.status === 'completed' ? 'success' : 'info',
    `/dashboard/customer/bookings/${booking.id}`,
  );
  res.json({ booking });
});

app.post('/api/bookings/:id/report', requireAuth, (req: AuthenticatedRequest, res) => {
  const schema = z.object({ issue: z.string().trim().min(5).max(400) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) {
    res.status(404).json({ error: 'Booking not found.' });
    return;
  }
  if (
    req.user!.role !== 'admin' &&
    booking.customerId !== req.user!.id &&
    booking.managerId !== req.user!.id
  ) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  booking.reportedIssue = parsed.data.issue;
  booking.updatedAt = new Date().toISOString();
  res.json({ booking });
});

// ---------- PAYMENTS (PAY AFTER SERVICE COMPLETION) ----------

app.get('/api/payments', requireAuth, (req: AuthenticatedRequest, res) => {
  let txns = store.transactions;
  if (req.user!.role === 'customer') {
    txns = txns.filter((t) => t.customerId === req.user!.id);
  } else if (req.user!.role === 'manager') {
    txns = txns.filter((t) => t.managerId === req.user!.id);
  }
  res.json({ items: txns });
});

app.post('/api/payments/init', requireAuth, requireRole('customer'), async (req: AuthenticatedRequest, res) => {
  const booking = store.bookings.find((b) => b.id === req.body?.bookingId && b.customerId === req.user!.id);
  if (!booking || booking.status !== 'completed' || booking.paymentStatus === 'paid') {
    res.status(409).json({ error: 'Payment is not available for this booking.' });
    return;
  }
  try {
    res.json({ url: await startPayment(booking.id, req.user!.email) });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// ---------- REVIEWS ----------

app.post('/api/reviews', requireAuth, requireRole('customer'), (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    bookingId: z.string().trim().min(1),
    rating: z.coerce.number().int().min(1).max(5),
    comment: z.string().trim().min(10, 'Please share a brief review (at least 10 characters).').max(600),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const booking = store.bookings.find((b) => b.id === parsed.data.bookingId);
  if (!booking || booking.customerId !== req.user!.id) {
    res.status(404).json({ error: 'Completed booking not found.' });
    return;
  }
  if (booking.status !== 'completed' || booking.paymentStatus !== 'paid') {
    res.status(400).json({ error: 'Reviews can be submitted after completing and paying for an event.' });
    return;
  }
  if (store.reviews.some((r) => r.bookingId === booking.id)) {
    res.status(409).json({ error: 'You have already reviewed this booking.' });
    return;
  }
  const review = {
    id: generateSafeId('rev'),
    bookingId: booking.id,
    packageId: booking.packageId,
    packageName: booking.packageName,
    customerId: booking.customerId,
    customerName: booking.customerName,
    eventType: `${booking.eventType} · ${booking.guestCount} Guests`,
    rating: parsed.data.rating,
    comment: parsed.data.comment,
    createdAt: new Date().toISOString(),
  };
  store.reviews.unshift(review);
  res.status(201).json({ review });
});

// ---------- MANAGER PACKAGE CRUD (WITH EMBEDDED MENU ITEMS) ----------

app.get('/api/manager/packages', requireAuth, requireRole('manager'), (req: AuthenticatedRequest, res) => {
  const items = store.packages.filter((p) => p.managerId === req.user!.id);
  res.json({ items });
});

app.post('/api/manager/packages', requireAuth, requireRole('manager'), (req: AuthenticatedRequest, res) => {
  const parsed = packageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const category = store.categories.find((c) => c.id === parsed.data.categoryId);
  if (!category) {
    res.status(400).json({ error: 'Invalid catering category selected.' });
    return;
  }
  const manager = store.findUserById(req.user!.id)!;
  const now = new Date().toISOString();
  const menuItems: MenuItem[] = parsed.data.menuItems.map((m) => ({
    id: m.id || generateSafeId('mi'),
    name: m.name,
    description: m.description,
    category: m.category as FoodCategory,
    imageUrl: sanitizeImageUrl(m.imageUrl),
  }));
  const pkg: CateringPackage = {
    id: generateSafeId('pkg'),
    managerId: manager.id,
    managerName: manager.name,
    businessName: manager.businessName || manager.name,
    businessAddress: manager.address,
    businessPhone: manager.phone,
    name: parsed.data.name,
    description: parsed.data.description,
    categoryId: category.id,
    categoryName: category.name,
    imageUrl: sanitizeImageUrl(parsed.data.imageUrl) || defaultImageForCategory(category.name),
    pricePerPerson: parsed.data.pricePerPerson,
    minGuests: parsed.data.minGuests,
    menuItems,
    additionalInfo: parsed.data.additionalInfo || '',
    featured: Boolean(parsed.data.featured),
    isPublished: parsed.data.isPublished !== false,
    createdAt: now,
    updatedAt: now,
  };
  store.packages.unshift(pkg);
  res.status(201).json({ package: pkg });
});

app.put('/api/manager/packages/:id', requireAuth, requireRole('manager'), (req: AuthenticatedRequest, res) => {
  const pkg = store.packages.find((p) => p.id === req.params.id);
  if (!pkg) {
    res.status(404).json({ error: 'Package not found.' });
    return;
  }
  if (pkg.managerId !== req.user!.id) {
    res.status(403).json({ error: 'You can only edit your own packages.' });
    return;
  }
  const parsed = packageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const category = store.categories.find((c) => c.id === parsed.data.categoryId);
  if (!category) {
    res.status(400).json({ error: 'Invalid catering category.' });
    return;
  }
  pkg.name = parsed.data.name;
  pkg.description = parsed.data.description;
  pkg.categoryId = category.id;
  pkg.categoryName = category.name;
  pkg.imageUrl = sanitizeImageUrl(parsed.data.imageUrl) || pkg.imageUrl;
  pkg.pricePerPerson = parsed.data.pricePerPerson;
  pkg.minGuests = parsed.data.minGuests;
  pkg.additionalInfo = parsed.data.additionalInfo || '';
  if (parsed.data.featured !== undefined) pkg.featured = parsed.data.featured;
  if (parsed.data.isPublished !== undefined) pkg.isPublished = parsed.data.isPublished;
  pkg.menuItems = parsed.data.menuItems.map((m) => ({
    id: m.id || generateSafeId('mi'),
    name: m.name,
    description: m.description,
    category: m.category as FoodCategory,
    imageUrl: sanitizeImageUrl(m.imageUrl),
  }));
  pkg.updatedAt = new Date().toISOString();
  res.json({ package: pkg });
});

app.delete('/api/manager/packages/:id', requireAuth, requireRole('manager'), (req: AuthenticatedRequest, res) => {
  const idx = store.packages.findIndex((p) => p.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Package not found.' });
    return;
  }
  const pkg = store.packages[idx];
  if (pkg.managerId !== req.user!.id) {
    res.status(403).json({ error: 'You can only delete your own packages.' });
    return;
  }
  const hasBookings = store.bookings.some((b) => b.packageId === pkg.id);
  if (hasBookings) {
    // Preserve historical booking records by unpublishing rather than deleting
    pkg.isPublished = false;
    pkg.updatedAt = new Date().toISOString();
    res.json({
      archived: true,
      message: 'This package has existing bookings, so it was unpublished to preserve booking history.',
      package: pkg,
    });
    return;
  }
  store.packages.splice(idx, 1);
  res.json({ deleted: true });
});

// ---------- ANALYTICS AGGREGATION (CHALLENGE 3) ----------

app.get('/api/analytics/customer', requireAuth, requireRole('customer'), (req: AuthenticatedRequest, res) => {
  res.json(store.computeCustomerAnalytics(req.user!.id));
});

app.get('/api/analytics/manager', requireAuth, requireRole('manager'), (req: AuthenticatedRequest, res) => {
  res.json(store.computeManagerAnalytics(req.user!.id));
});

app.get('/api/analytics/admin', requireAuth, requireRole('admin'), (_req, res) => {
  res.json(store.computeAdminAnalytics());
});

// ---------- ADMIN ROUTES ----------

app.get('/api/admin/users', requireAuth, requireRole('admin'), (req, res) => {
  const role = typeof req.query.role === 'string' ? req.query.role : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  let users = store.users.map((u) => store.getSafeUser(u));
  if (role && ['admin', 'manager', 'customer'].includes(role)) {
    users = users.filter((u) => u.role === role);
  }
  if (search) {
    users = users.filter(
      (u) =>
        u.name.toLowerCase().includes(search) ||
        u.email.toLowerCase().includes(search) ||
        (u.businessName || '').toLowerCase().includes(search),
    );
  }
  const enriched = users.map((u) => ({
    ...u,
    packageCount: u.role === 'manager' ? store.packages.filter((p) => p.managerId === u.id).length : 0,
    bookingCount:
      u.role === 'manager'
        ? store.bookings.filter((b) => b.managerId === u.id).length
        : store.bookings.filter((b) => b.customerId === u.id).length,
  }));
  res.json({ items: enriched });
});

app.post('/api/admin/managers', requireAuth, requireRole('admin'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().email(),
    password: z.string().min(8, 'Password must be at least 8 characters.').max(100),
    businessName: z.string().trim().min(2).max(100),
    phone: z.string().trim().max(30).optional(),
    address: z.string().trim().max(180).optional(),
    businessDescription: z.string().trim().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  if (store.findUserByEmail(parsed.data.email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }
  const mgr = {
    id: generateSafeId('mgr'),
    name: parsed.data.name,
    email: parsed.data.email.toLowerCase(),
    role: 'manager' as UserRole,
    phone: parsed.data.phone || '',
    address: parsed.data.address || '',
    businessName: parsed.data.businessName,
    businessDescription: parsed.data.businessDescription || 'Verified CaterPro catering partner.',
    isActive: true,
    passwordHash: hashPassword(parsed.data.password),
    createdAt: new Date().toISOString(),
  };
  store.users.unshift(mgr);
  res.status(201).json({ user: store.getSafeUser(mgr) });
});

app.patch('/api/admin/users/:id/role', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    role: z.enum(['admin', 'manager', 'customer']),
    businessName: z.string().trim().max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const user = store.findUserById(req.params.id);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (user.id === req.user!.id && parsed.data.role !== 'admin') {
    res.status(400).json({ error: 'You cannot demote your own administrator account.' });
    return;
  }
  user.role = parsed.data.role;
  if (parsed.data.role === 'manager' && !user.businessName) {
    user.businessName = parsed.data.businessName || `${user.name} Catering`;
  }
  res.json({ user: store.getSafeUser(user) });
});

app.patch('/api/admin/users/:id/active', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res) => {
  const schema = z.object({ isActive: z.boolean() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const user = store.findUserById(req.params.id);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (user.id === req.user!.id && !parsed.data.isActive) {
    res.status(400).json({ error: 'You cannot deactivate your own account.' });
    return;
  }
  user.isActive = parsed.data.isActive;
  res.json({ user: store.getSafeUser(user) });
});

app.get('/api/admin/packages', requireAuth, requireRole('admin'), (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const result = store.queryPackages({
    search,
    category,
    includeUnpublished: true,
    page: 1,
    limit: 48,
  });
  res.json(result);
});

app.patch('/api/admin/packages/:id', requireAuth, requireRole('admin'), (req, res) => {
  const schema = z.object({
    isPublished: z.boolean().optional(),
    featured: z.boolean().optional(),
    name: z.string().trim().min(3).max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const pkg = store.packages.find((p) => p.id === req.params.id);
  if (!pkg) {
    res.status(404).json({ error: 'Package not found.' });
    return;
  }
  if (parsed.data.isPublished !== undefined) pkg.isPublished = parsed.data.isPublished;
  if (parsed.data.featured !== undefined) pkg.featured = parsed.data.featured;
  if (parsed.data.name !== undefined) pkg.name = parsed.data.name;
  pkg.updatedAt = new Date().toISOString();
  res.json({ package: pkg });
});

app.delete('/api/admin/packages/:id', requireAuth, requireRole('admin'), (req, res) => {
  const idx = store.packages.findIndex((p) => p.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Package not found.' });
    return;
  }
  const pkg = store.packages[idx];
  const hasBookings = store.bookings.some((b) => b.packageId === pkg.id);
  if (hasBookings) {
    pkg.isPublished = false;
    pkg.updatedAt = new Date().toISOString();
    res.json({ archived: true, message: 'Package unpublished to protect historical booking records.' });
    return;
  }
  store.packages.splice(idx, 1);
  res.json({ deleted: true });
});

app.post('/api/admin/categories', requireAuth, requireRole('admin'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().min(5).max(240),
    imageUrl: z.string().trim().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const slug = parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (store.categories.some((c) => c.slug === slug)) {
    res.status(409).json({ error: 'A category with that name already exists.' });
    return;
  }
  const cat = {
    id: generateSafeId('cat'),
    name: parsed.data.name,
    slug,
    description: parsed.data.description,
    imageUrl: sanitizeImageUrl(parsed.data.imageUrl) || defaultImageForCategory(parsed.data.name),
    createdAt: new Date().toISOString(),
  };
  store.categories.push(cat);
  res.status(201).json({ category: cat });
});

app.put('/api/admin/categories/:id', requireAuth, requireRole('admin'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().min(5).max(240),
    imageUrl: z.string().trim().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  const cat = store.categories.find((c) => c.id === req.params.id);
  if (!cat) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }
  cat.name = parsed.data.name;
  cat.slug = parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  cat.description = parsed.data.description;
  cat.imageUrl = sanitizeImageUrl(parsed.data.imageUrl) || cat.imageUrl;
  store.packages.forEach((p) => {
    if (p.categoryId === cat.id) p.categoryName = cat.name;
  });
  res.json({ category: cat });
});

app.delete('/api/admin/categories/:id', requireAuth, requireRole('admin'), (req, res) => {
  const idx = store.categories.findIndex((c) => c.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }
  const used = store.packages.some((p) => p.categoryId === req.params.id);
  if (used) {
    res.status(409).json({ error: 'Cannot delete a category that has assigned catering packages.' });
    return;
  }
  store.categories.splice(idx, 1);
  res.json({ deleted: true });
});

app.post('/api/admin/transactions/:id/refund', requireAuth, requireRole('admin'), (req, res) => {
  const txn = store.transactions.find((t) => t.id === req.params.id);
  if (!txn) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }
  if (txn.status !== 'paid') {
    res.status(400).json({ error: 'Only paid transactions can be refunded.' });
    return;
  }
  txn.status = 'refunded';
  const booking = store.bookings.find((b) => b.id === txn.bookingId);
  if (booking) {
    booking.paymentStatus = 'refunded';
  }
  res.json({ transaction: txn });
});

// ---------- GEMINI AI CATERING ASSISTANT ----------

app.post('/api/ai/chat', async (req, res) => {
  const schema = z.object({
    message: z.string().trim().min(2, 'Please enter a message.').max(1000),
    history: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          text: z.string().max(2000),
        }),
      )
      .max(20)
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: getZodError(parsed.error) });
    return;
  }
  try {
    const publishedPackages = store.packages.filter((p) => p.isPublished);
    const reply = await runCaterProAssistant(
      parsed.data.message,
      parsed.data.history || [],
      publishedPackages,
    );
    res.json({ reply });
  } catch (err) {
    const status = (err as Error & { status?: number }).status || 502;
    res.status(status).json({
      error: (err as Error).message || 'CaterPro Assistant could not respond right now.',
    });
  }
});

// Unknown API route -> 404 JSON
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// ---------- STATIC & VITE MIDDLEWARE ----------

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[CaterPro Server Error]', err.message);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

async function startServer(): Promise<void> {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CaterPro server listening on http://localhost:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Failed to start CaterPro server:', err);
    process.exit(1);
  });
}

export default app;
