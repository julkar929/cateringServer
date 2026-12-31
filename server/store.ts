import type {
  AdminAnalytics,
  AppNotification,
  Booking,
  BookingStatus,
  CateringCategory,
  CateringPackage,
  ContactMessage,
  CustomerAnalytics,
  ManagerAnalytics,
  ManagerPerformanceStat,
  MonthlyRevenuePoint,
  PaginatedResponse,
  PaymentTransaction,
  PopularPackageStat,
  Review,
  StatusDistributionPoint,
  User,
  UserRole,
} from '../shared/types.ts';
import {
  generateBookingCode,
  generateSafeId,
  generateTransactionCode,
  hashPassword,
  verifyPassword,
} from './security.ts';

export interface StoredUser extends User {
  passwordHash: string;
}

export interface PackageQueryParams {
  search?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: 'price_asc' | 'price_desc' | 'newest' | 'featured';
  page?: number;
  limit?: number;
  includeUnpublished?: boolean;
  managerId?: string;
}

const IMG = {
  hero: '/src/assets/images/hero_catering_banquet_1798657804394.jpg',
  wedding: '/src/assets/images/pkg_wedding_feast_1798657806420.jpg',
  corporate: '/src/assets/images/pkg_corporate_executive_1798657807950.jpg',
  birthday: '/src/assets/images/pkg_birthday_celebration_1798657809854.jpg',
  outdoor: '/src/assets/images/pkg_outdoor_bbq_1798657806198.jpg',
  family: '/src/assets/images/pkg_family_gathering_1798657807116.jpg',
};

const STATUS_LABELS: Record<BookingStatus, string> = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  preparation: 'Preparation',
  in_progress: 'In Progress',
  completed: 'Completed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

class CaterProStore {
  users: StoredUser[] = [];
  categories: CateringCategory[] = [];
  packages: CateringPackage[] = [];
  bookings: Booking[] = [];
  transactions: PaymentTransaction[] = [];
  reviews: Review[] = [];
  notifications: AppNotification[] = [];
  wishlists: Map<string, Set<string>> = new Map();
  contactMessages: ContactMessage[] = [];
  adminClaimed = false;

  constructor() {
    this.seedInitialData();
  }

  public isAdminEnvConfigured(): boolean {
    return Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim().length >= 8);
  }

  public isAdminSetupRequired(): boolean {
    if (this.isAdminEnvConfigured()) return false;
    return !this.adminClaimed && !this.users.some((u) => u.role === 'admin' && u.passwordHash.includes(':'));
  }

  public getSafeUser(user: StoredUser): User {
    const { passwordHash: _ignored, ...safe } = user;
    return safe;
  }

  public findUserByEmail(email: string): StoredUser | undefined {
    const lower = email.trim().toLowerCase();
    return this.users.find((u) => u.email.toLowerCase() === lower);
  }

  public findUserById(id: string): StoredUser | undefined {
    return this.users.find((u) => u.id === id);
  }

  public verifyAdminEnvLogin(email: string, password: string): StoredUser | null {
    if (!this.isAdminEnvConfigured()) return null;
    const expectedPassword = process.env.ADMIN_PASSWORD!.trim();
    const expectedEmail = (process.env.ADMIN_EMAIL?.trim() || 'admin@caterpro.com').toLowerCase();
    if (email.trim().toLowerCase() !== expectedEmail) return null;
    const expectedHash = hashPassword(expectedPassword);
    if (!verifyPassword(password, expectedHash)) return null;

    let adminUser = this.users.find((u) => u.role === 'admin' && u.email.toLowerCase() === expectedEmail);
    if (!adminUser) {
      adminUser = {
        id: 'usr_admin_env',
        name: 'Platform Administrator',
        email: expectedEmail,
        role: 'admin',
        phone: '+880 1700-000100',
        address: 'Gulshan Avenue, Dhaka',
        isActive: true,
        passwordHash: '',
        createdAt: new Date().toISOString(),
      };
      this.users.unshift(adminUser);
    }
    return adminUser;
  }

  public claimFirstRunAdmin(name: string, email: string, password: string): StoredUser {
    if (!this.isAdminSetupRequired()) {
      throw new Error('Admin account has already been configured.');
    }
    const normalizedEmail = email.trim().toLowerCase();
    const existing = this.findUserByEmail(normalizedEmail);
    if (existing) {
      throw new Error('An account with that email already exists.');
    }
    const adminUser: StoredUser = {
      id: generateSafeId('usr'),
      name: name.trim(),
      email: normalizedEmail,
      role: 'admin',
      phone: '+880 1700-000100',
      address: 'Dhaka, Bangladesh',
      isActive: true,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.users.unshift(adminUser);
    this.adminClaimed = true;
    return adminUser;
  }

  public createNotification(
    userId: string,
    title: string,
    message: string,
    type: 'info' | 'success' | 'warning',
    link?: string,
  ): void {
    this.notifications.unshift({
      id: generateSafeId('ntf'),
      userId,
      title,
      message,
      type,
      read: false,
      link,
      createdAt: new Date().toISOString(),
    });
  }

  public queryPackages(params: PackageQueryParams): PaginatedResponse<CateringPackage> {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(48, Math.max(1, Number(params.limit) || 6));

    let pool = [...this.packages];
    if (!params.includeUnpublished) {
      pool = pool.filter((pkg) => pkg.isPublished);
    }
    if (params.managerId) {
      pool = pool.filter((pkg) => pkg.managerId === params.managerId);
    }

    const prices = pool.map((p) => p.pricePerPerson);
    const minAvailablePrice = prices.length ? Math.min(...prices) : 0;
    const maxAvailablePrice = prices.length ? Math.max(...prices) : 2000;

    if (params.search && params.search.trim()) {
      const q = params.search.trim().toLowerCase();
      pool = pool.filter(
        (pkg) =>
          pkg.name.toLowerCase().includes(q) ||
          pkg.description.toLowerCase().includes(q) ||
          pkg.categoryName.toLowerCase().includes(q) ||
          pkg.businessName.toLowerCase().includes(q) ||
          pkg.menuItems.some((m) => m.name.toLowerCase().includes(q)),
      );
    }

    if (params.category && params.category !== 'all') {
      const cat = params.category.trim().toLowerCase();
      pool = pool.filter(
        (pkg) =>
          pkg.categoryId.toLowerCase() === cat ||
          pkg.categoryName.toLowerCase() === cat ||
          pkg.categoryName.toLowerCase().replace(/\s+/g, '-') === cat,
      );
    }

    if (typeof params.minPrice === 'number' && !Number.isNaN(params.minPrice)) {
      pool = pool.filter((pkg) => pkg.pricePerPerson >= params.minPrice!);
    }

    if (typeof params.maxPrice === 'number' && !Number.isNaN(params.maxPrice)) {
      pool = pool.filter((pkg) => pkg.pricePerPerson <= params.maxPrice!);
    }

    switch (params.sort) {
      case 'price_asc':
        pool.sort((a, b) => a.pricePerPerson - b.pricePerPerson);
        break;
      case 'price_desc':
        pool.sort((a, b) => b.pricePerPerson - a.pricePerPerson);
        break;
      case 'newest':
        pool.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        break;
      case 'featured':
      default:
        pool.sort((a, b) => Number(b.featured) - Number(a.featured) || a.pricePerPerson - b.pricePerPerson);
        break;
    }

    const total = pool.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * limit;
    const items = pool.slice(start, start + limit);

    return {
      items,
      total,
      page: safePage,
      limit,
      totalPages,
      minAvailablePrice,
      maxAvailablePrice,
    };
  }

  private buildMonthlySeries(bookings: Booking[], txns: PaymentTransaction[]): MonthlyRevenuePoint[] {
    const months = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const map = new Map<string, { revenue: number; bookings: number }>();
    months.forEach((m) => map.set(m, { revenue: 0, bookings: 0 }));

    for (const b of bookings) {
      const date = new Date(b.createdAt);
      const label = months[Math.max(0, Math.min(5, date.getUTCMonth() - 6))];
      const key = months.includes(label) ? label : 'Dec';
      const entry = map.get(key)!;
      entry.bookings += 1;
    }

    for (const t of txns) {
      if (t.status !== 'paid') continue;
      const date = new Date(t.verifiedAt || t.createdAt);
      const label = months[Math.max(0, Math.min(5, date.getUTCMonth() - 6))];
      const key = months.includes(label) ? label : 'Dec';
      const entry = map.get(key)!;
      entry.revenue += t.amount;
    }

    return months.map((month) => ({
      month,
      revenue: map.get(month)!.revenue,
      bookings: map.get(month)!.bookings,
    }));
  }

  private buildStatusDistribution(bookings: Booking[]): StatusDistributionPoint[] {
    const counts = new Map<BookingStatus, number>();
    for (const b of bookings) {
      counts.set(b.status, (counts.get(b.status) || 0) + 1);
    }
    const order: BookingStatus[] = ['pending', 'confirmed', 'preparation', 'in_progress', 'completed', 'rejected', 'cancelled'];
    return order
      .filter((s) => (counts.get(s) || 0) > 0)
      .map((s) => ({
        status: s,
        label: STATUS_LABELS[s],
        count: counts.get(s) || 0,
      }));
  }

  private buildPopularPackages(bookings: Booking[]): PopularPackageStat[] {
    const map = new Map<string, PopularPackageStat>();
    for (const b of bookings) {
      if (b.status === 'cancelled' || b.status === 'rejected') continue;
      const existing = map.get(b.packageId);
      if (existing) {
        existing.bookingsCount += 1;
        existing.totalGuests += b.guestCount;
        existing.revenue += b.totalAmount;
      } else {
        map.set(b.packageId, {
          packageId: b.packageId,
          packageName: b.packageName,
          categoryName: b.categoryName,
          bookingsCount: 1,
          totalGuests: b.guestCount,
          revenue: b.totalAmount,
        });
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.bookingsCount - a.bookingsCount || b.revenue - a.revenue)
      .slice(0, 6);
  }

  public computeAdminAnalytics(): AdminAnalytics {
    const totalCustomers = this.users.filter((u) => u.role === 'customer').length;
    const totalManagers = this.users.filter((u) => u.role === 'manager').length;
    const totalPackages = this.packages.length;
    const totalBookings = this.bookings.length;
    const completedEvents = this.bookings.filter((b) => b.status === 'completed').length;
    const awaitingBookings = this.bookings.filter(
      (b) => b.status === 'completed' && b.paymentStatus !== 'paid',
    );
    const totalRevenueReceived = this.transactions
      .filter((t) => t.status === 'paid')
      .reduce((sum, t) => sum + t.amount, 0);

    const managerPerformance: ManagerPerformanceStat[] = this.users
      .filter((u) => u.role === 'manager')
      .map((mgr) => {
        const mgrPkgs = this.packages.filter((p) => p.managerId === mgr.id);
        const mgrBookings = this.bookings.filter((b) => b.managerId === mgr.id);
        const mgrPaid = this.transactions
          .filter((t) => t.managerId === mgr.id && t.status === 'paid')
          .reduce((sum, t) => sum + t.amount, 0);
        return {
          managerId: mgr.id,
          businessName: mgr.businessName || mgr.name,
          totalPackages: mgrPkgs.length,
          totalBookings: mgrBookings.length,
          completedEvents: mgrBookings.filter((b) => b.status === 'completed').length,
          revenueReceived: mgrPaid,
        };
      })
      .sort((a, b) => b.revenueReceived - a.revenueReceived);

    return {
      totalCustomers,
      totalManagers,
      totalPackages,
      totalBookings,
      completedEvents,
      awaitingPaymentCount: awaitingBookings.length,
      awaitingPaymentAmount: awaitingBookings.reduce((s, b) => s + b.totalAmount, 0),
      totalRevenueReceived,
      monthlyRevenue: this.buildMonthlySeries(this.bookings, this.transactions),
      statusDistribution: this.buildStatusDistribution(this.bookings),
      popularPackages: this.buildPopularPackages(this.bookings),
      managerPerformance,
    };
  }

  public computeManagerAnalytics(managerId: string): ManagerAnalytics {
    const pkgs = this.packages.filter((p) => p.managerId === managerId);
    const mgrBookings = this.bookings.filter((b) => b.managerId === managerId);
    const mgrTxns = this.transactions.filter((t) => t.managerId === managerId);
    const awaiting = mgrBookings.filter((b) => b.status === 'completed' && b.paymentStatus !== 'paid');
    const paidTxns = mgrTxns.filter((t) => t.status === 'paid');

    return {
      totalPackages: pkgs.length,
      totalBookingRequests: mgrBookings.length,
      pendingRequests: mgrBookings.filter((b) => b.status === 'pending').length,
      confirmedBookings: mgrBookings.filter((b) =>
        ['confirmed', 'preparation', 'in_progress'].includes(b.status),
      ).length,
      completedEvents: mgrBookings.filter((b) => b.status === 'completed').length,
      totalRevenueProjected: mgrBookings
        .filter((b) => !['cancelled', 'rejected'].includes(b.status))
        .reduce((sum, b) => sum + b.totalAmount, 0),
      totalRevenueReceived: paidTxns.reduce((sum, t) => sum + t.amount, 0),
      successfulTransactions: paidTxns.length,
      awaitingPaymentCount: awaiting.length,
      awaitingPaymentAmount: awaiting.reduce((sum, b) => sum + b.totalAmount, 0),
      monthlyRevenue: this.buildMonthlySeries(mgrBookings, mgrTxns),
      statusDistribution: this.buildStatusDistribution(mgrBookings),
      popularPackages: this.buildPopularPackages(mgrBookings),
    };
  }

  public computeCustomerAnalytics(customerId: string): CustomerAnalytics {
    const custBookings = this.bookings.filter((b) => b.customerId === customerId);
    const paidTxns = this.transactions.filter((t) => t.customerId === customerId && t.status === 'paid');
    const wishlist = this.wishlists.get(customerId);
    return {
      totalBookings: custBookings.length,
      pendingRequests: custBookings.filter((b) => b.status === 'pending').length,
      confirmedBookings: custBookings.filter((b) =>
        ['confirmed', 'preparation', 'in_progress'].includes(b.status),
      ).length,
      completedEvents: custBookings.filter((b) => b.status === 'completed').length,
      awaitingPaymentCount: custBookings.filter(
        (b) => b.status === 'completed' && b.paymentStatus !== 'paid',
      ).length,
      totalAmountPaid: paidTxns.reduce((sum, t) => sum + t.amount, 0),
      wishlistCount: wishlist ? wishlist.size : 0,
    };
  }

  private seedInitialData(): void {
    // Locked partner showcase records (no reachable password hashes).
    const mgr1: StoredUser = {
      id: 'mgr_royal',
      name: 'Tariqul Islam',
      email: 'partner@royaldastarkhwan.example',
      role: 'manager',
      phone: '+880 1711-234560',
      address: 'Road 11, Banani, Dhaka',
      businessName: 'Royal Dastarkhwan Kitchens',
      businessDescription: 'Heritage wedding banquets, slow-cooked saffron kacchi, and ceremonial table service for up to 1,500 guests.',
      businessImage: IMG.wedding,
      isActive: true,
      passwordHash: '',
      createdAt: '2026-07-02T09:00:00.000Z',
    };
    const mgr2: StoredUser = {
      id: 'mgr_tablecraft',
      name: 'Nadia Rahman',
      email: 'events@tablecraftdining.example',
      role: 'manager',
      phone: '+880 1711-889012',
      address: 'Gulshan 2, Dhaka',
      businessName: 'Tablecraft Executive Dining',
      businessDescription: 'Punctual boardroom lunches, multi-day conference catering, and curated grazing bars for modern workplaces.',
      businessImage: IMG.corporate,
      isActive: true,
      passwordHash: '',
      createdAt: '2026-07-10T10:30:00.000Z',
    };
    const mgr3: StoredUser = {
      id: 'mgr_ember',
      name: 'Kamrul Hasan',
      email: 'bookings@gardenember.example',
      role: 'manager',
      phone: '+880 1712-445566',
      address: 'Dhanmondi 27, Dhaka',
      businessName: 'Garden Ember Catering Co.',
      businessDescription: 'Live charcoal BBQ stations, open-air rooftop dinners, and warm family-style weekend feasts.',
      businessImage: IMG.outdoor,
      isActive: true,
      passwordHash: '',
      createdAt: '2026-07-18T12:00:00.000Z',
    };

    const cust1: StoredUser = {
      id: 'cust_farhana',
      name: 'Farhana Chowdhury',
      email: 'farhana.c@example.com',
      role: 'customer',
      phone: '+880 1819-102030',
      address: 'Uttara Sector 4, Dhaka',
      isActive: true,
      passwordHash: '',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    const cust2: StoredUser = {
      id: 'cust_rafin',
      name: 'Rafin Ahmed',
      email: 'rafin.ahmed@example.com',
      role: 'customer',
      phone: '+880 1715-667788',
      address: 'Banani DOHS, Dhaka',
      isActive: true,
      passwordHash: '',
      createdAt: '2026-08-14T14:00:00.000Z',
    };
    const cust3: StoredUser = {
      id: 'cust_mehnaz',
      name: 'Mehnaz Karim',
      email: 'mehnaz.k@example.com',
      role: 'customer',
      phone: '+880 1911-334455',
      address: 'Bashundhara R/A, Dhaka',
      isActive: true,
      passwordHash: '',
      createdAt: '2026-09-05T11:15:00.000Z',
    };
    const cust4: StoredUser = {
      id: 'cust_sabbir',
      name: 'Sabbir Hossain',
      email: 'sabbir.h@example.com',
      role: 'customer',
      phone: '+880 1612-998877',
      address: 'Mirpur DOHS, Dhaka',
      isActive: true,
      passwordHash: '',
      createdAt: '2026-10-12T16:45:00.000Z',
    };

    this.users = [mgr1, mgr2, mgr3, cust1, cust2, cust3, cust4];

    this.categories = [
      {
        id: 'cat_wedding',
        name: 'Wedding Catering',
        slug: 'wedding-catering',
        description: 'Ceremonial multi-course feasts crafted for holud, nikah, and grand receptions.',
        imageUrl: IMG.wedding,
        createdAt: '2026-07-01T08:00:00.000Z',
      },
      {
        id: 'cat_corporate',
        name: 'Corporate Catering',
        slug: 'corporate-catering',
        description: 'Refined boardroom lunches, executive buffets, and seamless summit coffee bars.',
        imageUrl: IMG.corporate,
        createdAt: '2026-07-01T08:05:00.000Z',
      },
      {
        id: 'cat_birthday',
        name: 'Birthday Party Catering',
        slug: 'birthday-party-catering',
        description: 'Artisanal bite-sized canapes, live stations, and dessert bars for milestone celebrations.',
        imageUrl: IMG.birthday,
        createdAt: '2026-07-01T08:10:00.000Z',
      },
      {
        id: 'cat_outdoor',
        name: 'Outdoor Event Catering',
        slug: 'outdoor-event-catering',
        description: 'Live charcoal grills, garden evening tables, and self-contained rooftop service.',
        imageUrl: IMG.outdoor,
        createdAt: '2026-07-01T08:15:00.000Z',
      },
      {
        id: 'cat_family',
        name: 'Family Gathering Catering',
        slug: 'family-gathering-catering',
        description: 'Generous family-style platters designed for anniversaries, reunions, and dinners.',
        imageUrl: IMG.family,
        createdAt: '2026-07-01T08:20:00.000Z',
      },
    ];

    this.packages = [
      {
        id: 'pkg_royal_kacchi',
        managerId: mgr1.id,
        managerName: mgr1.name,
        businessName: mgr1.businessName!,
        businessAddress: mgr1.address,
        businessPhone: mgr1.phone,
        name: 'Royal Saffron Wedding Banquet',
        description: 'A signature ceremonial banquet anchored by slow-sealed mutton kacchi biriyani, roasted chicken, heritage borhani, and pistachio desserts.',
        categoryId: 'cat_wedding',
        categoryName: 'Wedding Catering',
        imageUrl: IMG.wedding,
        pricePerPerson: 950,
        minGuests: 100,
        featured: true,
        isPublished: true,
        additionalInfo: 'Includes chafing equipment, porcelain dinnerware, uniformed serving staff, and setup 90 minutes prior to service.',
        menuItems: [
          { id: 'm1', name: 'Crispy Shami Kebab', description: 'Spiced minced beef patties with fresh mint chutney.', category: 'Appetizer' },
          { id: 'm2', name: 'Old Dhaka Mutton Kacchi', description: 'Saffron-infused basmati layered with tender bone-in mutton and baby potatoes.', category: 'Main Course' },
          { id: 'm3', name: 'Shahi Chicken Roast', description: 'Golden braised chicken leg finished in aromatic ghee and cashew gravy.', category: 'Main Course' },
          { id: 'm4', name: 'Zarda Pulao & Firni Trio', description: 'Sweetened saffron rice paired with chilled cardamom rice pudding.', category: 'Dessert' },
          { id: 'm5', name: 'Spiced Mint Borhani', description: 'Traditional yogurt digestive blended with roasted cumin and green chili.', category: 'Beverage' },
        ],
        createdAt: '2026-07-15T10:00:00.000Z',
        updatedAt: '2026-11-10T10:00:00.000Z',
      },
      {
        id: 'pkg_exec_summit',
        managerId: mgr2.id,
        managerName: mgr2.name,
        businessName: mgr2.businessName!,
        businessAddress: mgr2.address,
        businessPhone: mgr2.phone,
        name: 'Executive Summit Buffet',
        description: 'Balanced midday spread crafted for leadership offsites, conferences, and client workshops with vegetarian and gluten-conscious labels.',
        categoryId: 'cat_corporate',
        categoryName: 'Corporate Catering',
        imageUrl: IMG.corporate,
        pricePerPerson: 620,
        minGuests: 25,
        featured: true,
        isPublished: true,
        additionalInfo: 'Individual dietary tent cards, compostable or ceramic plating options, and punctual 30-minute early setup.',
        menuItems: [
          { id: 'm6', name: 'Smoked Salmon Sourdough Sliders', description: 'Cream cheese dill spread on artisan rye with capers.', category: 'Appetizer' },
          { id: 'm7', name: 'Herb-Crusted Chicken Grain Bowl', description: 'Roasted lemon chicken over herbed quinoa, avocado, and cherry tomatoes.', category: 'Main Course' },
          { id: 'm8', name: 'Roasted Beet & Citrus Greens', description: 'Baby arugula, caramelized walnuts, and honey vinaigrette.', category: 'Side Dish' },
          { id: 'm9', name: 'Dark Chocolate Espresso Tart', description: 'Bittersweet ganache in a crisp almond butter shell.', category: 'Dessert' },
          { id: 'm10', name: 'Infused Citrus & Mint Carafes', description: 'Chilled sparkling water with orange slices and garden mint.', category: 'Beverage' },
        ],
        createdAt: '2026-07-20T11:00:00.000Z',
        updatedAt: '2026-11-12T11:00:00.000Z',
      },
      {
        id: 'pkg_birthday_soiree',
        managerId: mgr2.id,
        managerName: mgr2.name,
        businessName: mgr2.businessName!,
        businessAddress: mgr2.address,
        businessPhone: mgr2.phone,
        name: 'Birthday Soiree Tasting Bar',
        description: 'Curated tiered grazing table featuring savory canapes, glazed skewers, and patisserie desserts ideal for stylish birthday gatherings.',
        categoryId: 'cat_birthday',
        categoryName: 'Birthday Party Catering',
        imageUrl: IMG.birthday,
        pricePerPerson: 490,
        minGuests: 30,
        featured: true,
        isPublished: true,
        additionalInfo: 'Includes travertine riser display styling, cocktail napkins, and dessert plating service.',
        menuItems: [
          { id: 'm11', name: 'Caprese Heirloom Skewers', description: 'Cherry tomatoes, fresh mozzarella, and basil balsamic glaze.', category: 'Appetizer' },
          { id: 'm12', name: 'Savory Mushroom Tartlets', description: 'Thyme-roasted wild mushrooms in crisp pastry cups.', category: 'Appetizer' },
          { id: 'm13', name: 'Teriyaki Glazed Chicken Skewers', description: 'Char-grilled tender bites topped with toasted sesame and scallions.', category: 'Main Course' },
          { id: 'm14', name: 'Berry Cheesecake Verrines & Macarons', description: 'Assorted French macarons alongside vanilla bean berry cups.', category: 'Dessert' },
          { id: 'm15', name: 'Hibiscus Berry Cooler', description: 'Refreshing floral mocktail chilled over crushed ice.', category: 'Beverage' },
        ],
        createdAt: '2026-08-05T09:00:00.000Z',
        updatedAt: '2026-11-15T09:00:00.000Z',
      },
      {
        id: 'pkg_garden_ember',
        managerId: mgr3.id,
        managerName: mgr3.name,
        businessName: mgr3.businessName!,
        businessAddress: mgr3.address,
        businessPhone: mgr3.phone,
        name: 'Twilight Garden Live BBQ',
        description: 'Open-flame rooftop and lawn barbecue menu served fresh off the grill with blistered flatbreads, charred vegetables, and herb dips.',
        categoryId: 'cat_outdoor',
        categoryName: 'Outdoor Event Catering',
        imageUrl: IMG.outdoor,
        pricePerPerson: 780,
        minGuests: 40,
        featured: true,
        isPublished: true,
        additionalInfo: 'Requires ventilated outdoor terrace or lawn access. Live grill chef and two assistants included.',
        menuItems: [
          { id: 'm16', name: 'Charred Garlic Prawn Skewers', description: 'Lemon-herb tiger prawns seared directly over white oak embers.', category: 'Appetizer' },
          { id: 'm17', name: 'Smoky Beef & Chicken Seekh Kebabs', description: 'Hand-minced spiced skewers served sizzling off the iron rod.', category: 'Main Course' },
          { id: 'm18', name: 'Blistered Flatbread & Tzatziki', description: 'Warm pita breads with cool cucumber-dill yogurt and smoked tomato salsa.', category: 'Side Dish' },
          { id: 'm19', name: 'Char-Grilled Seasonal Vegetables', description: 'Courgette, red onion, and asparagus brushed with olive oil.', category: 'Side Dish' },
          { id: 'm20', name: 'Grilled Pineapple & Mint Spritz', description: 'Smoked citrus mocktail tailored for evening garden gatherings.', category: 'Beverage' },
        ],
        createdAt: '2026-08-18T14:00:00.000Z',
        updatedAt: '2026-11-20T14:00:00.000Z',
      },
      {
        id: 'pkg_family_feast',
        managerId: mgr3.id,
        managerName: mgr3.name,
        businessName: mgr3.businessName!,
        businessAddress: mgr3.address,
        businessPhone: mgr3.phone,
        name: 'Classic Family Reunion Feast',
        description: 'Comforting family-style stoneware platters bringing together slow-braised curries, aromatic herb rice, crisp starters, and classic sweets.',
        categoryId: 'cat_family',
        categoryName: 'Family Gathering Catering',
        imageUrl: IMG.family,
        pricePerPerson: 460,
        minGuests: 25,
        featured: true,
        isPublished: true,
        additionalInfo: 'Ideal for housewarming dinners, anniversaries, and Eid/weekend family get-togethers.',
        menuItems: [
          { id: 'm21', name: 'Vegetable Samosa & Pakora Basket', description: 'Crisp savory starters served with fresh coriander-mint dip.', category: 'Appetizer' },
          { id: 'm22', name: 'Slow-Braised Beef Bhuna', description: 'Tender spiced beef simmered in caramelized onion masala.', category: 'Main Course' },
          { id: 'm23', name: 'Herb & Nut Basmati Pulao', description: 'Fluffy aromatic long-grain rice studded with golden cashews and raisins.', category: 'Main Course' },
          { id: 'm24', name: 'Roasted Spiced Root Vegetables', description: 'Oven-charred carrots, cauliflower, and baby potatoes.', category: 'Side Dish' },
          { id: 'm25', name: 'Saffron Rasmalai Bowls', description: 'Soft cottage cheese medallions steeped in chilled rose milk.', category: 'Dessert' },
        ],
        createdAt: '2026-09-02T10:00:00.000Z',
        updatedAt: '2026-11-22T10:00:00.000Z',
      },
      {
        id: 'pkg_intimate_nikah',
        managerId: mgr1.id,
        managerName: mgr1.name,
        businessName: mgr1.businessName!,
        businessAddress: mgr1.address,
        businessPhone: mgr1.phone,
        name: 'Intimate Nikah & Holud Table',
        description: 'Refined mid-sized celebration package pairing chicken morog pulao, grilled kebabs, and fresh seasonal sweets for closer gatherings.',
        categoryId: 'cat_wedding',
        categoryName: 'Wedding Catering',
        imageUrl: IMG.wedding,
        pricePerPerson: 680,
        minGuests: 50,
        featured: true,
        isPublished: true,
        additionalInfo: 'Includes floral chafing accents, plated table service for VIP family tables, and beverage station.',
        menuItems: [
          { id: 'm26', name: 'Chicken Malai Tikka', description: 'Velvety yogurt-cardamom grilled chicken bites.', category: 'Appetizer' },
          { id: 'm27', name: 'Traditional Morog Pulao', description: 'Fragrant chinigura rice simmered with saffron-spiced chicken.', category: 'Main Course' },
          { id: 'm28', name: 'Mutton Rezala', description: 'Delicate white-gravy mutton slow cooked with almond paste.', category: 'Main Course' },
          { id: 'm29', name: 'Pistachio Kulfi Falooda', description: 'House-churned condensed milk ice cream with vermicelli.', category: 'Dessert' },
        ],
        createdAt: '2026-09-12T12:00:00.000Z',
        updatedAt: '2026-11-24T12:00:00.000Z',
      },
      {
        id: 'pkg_smart_boardroom',
        managerId: mgr2.id,
        managerName: mgr2.name,
        businessName: mgr2.businessName!,
        businessAddress: mgr2.address,
        businessPhone: mgr2.phone,
        name: 'Essential Boardroom Boxed Lunch',
        description: 'Clean, fuss-free executive lunch service for quarterly reviews, team trainings, and investor briefings.',
        categoryId: 'cat_corporate',
        categoryName: 'Corporate Catering',
        imageUrl: IMG.corporate,
        pricePerPerson: 390,
        minGuests: 15,
        featured: false,
        isPublished: true,
        additionalInfo: 'Zero mess packaging with cutlery kits and labeled dietary tags.',
        menuItems: [
          { id: 'm30', name: 'Grilled Focaccia Sandwich', description: 'Roasted peppers, herb pesto, and mozzarella on artisan bread.', category: 'Main Course' },
          { id: 'm31', name: 'Fresh Kale & Grain Salad', description: 'Lightly dressed seasonal salad with toasted seeds.', category: 'Side Dish' },
          { id: 'm32', name: 'Sea Salt Brownie Square', description: 'Rich baked fudge brownie wrapped individually.', category: 'Dessert' },
          { id: 'm33', name: 'Cold Brew Iced Coffee or Juice', description: 'Choice of locally roasted brew or fresh orange juice.', category: 'Beverage' },
        ],
        createdAt: '2026-10-01T08:00:00.000Z',
        updatedAt: '2026-11-28T08:00:00.000Z',
      },
      {
        id: 'pkg_grand_gala',
        managerId: mgr1.id,
        managerName: mgr1.name,
        businessName: mgr1.businessName!,
        businessAddress: mgr1.address,
        businessPhone: mgr1.phone,
        name: 'Signature Grand Reception Gala',
        description: 'Our premier full-service banquet combining live tandoor breads, seafood starters, dual main entrees, and artisanal dessert theatre.',
        categoryId: 'cat_wedding',
        categoryName: 'Wedding Catering',
        imageUrl: IMG.hero,
        pricePerPerson: 1250,
        minGuests: 150,
        featured: false,
        isPublished: true,
        additionalInfo: 'Dedicated event floor captain, custom printed menu cards, and live dessert finishing station.',
        menuItems: [
          { id: 'm34', name: 'Tandoori King Prawns', description: 'Spiced jumbo prawns roasted in clay oven.', category: 'Appetizer' },
          { id: 'm35', name: 'Whole Roasted Spiced Leg of Lamb', description: 'Slow-roasted carved lamb with saffron jus.', category: 'Main Course' },
          { id: 'm36', name: 'Saffron Kacchi & Garlic Naan', description: 'Signature basmati feast paired with live-baked garlic naan.', category: 'Main Course' },
          { id: 'm37', name: 'Warm Gulab Jamun & Pistachio Cheesecake', description: 'Fusion plated dessert pairing served warm and chilled.', category: 'Dessert' },
        ],
        createdAt: '2026-10-15T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
    ];

    const makeBooking = (
      id: string,
      code: string,
      cust: StoredUser,
      pkg: CateringPackage,
      guests: number,
      eventType: string,
      eventDate: string,
      location: string,
      status: BookingStatus,
      paymentStatus: Booking['paymentStatus'],
      createdAt: string,
      notes = 'Standard vegetarian table option for 10% of guests.',
    ): Booking => ({
      id,
      bookingCode: code,
      customerId: cust.id,
      customerName: cust.name,
      customerEmail: cust.email,
      customerPhone: cust.phone || '+880 1700-000000',
      managerId: pkg.managerId,
      managerName: pkg.managerName,
      businessName: pkg.businessName,
      packageId: pkg.id,
      packageName: pkg.name,
      packageImage: pkg.imageUrl,
      categoryName: pkg.categoryName,
      menuSnapshot: pkg.menuItems,
      pricePerPerson: pkg.pricePerPerson,
      guestCount: guests,
      totalAmount: pkg.pricePerPerson * guests,
      eventType,
      eventDate,
      eventLocation: location,
      specialInstructions: notes,
      status,
      paymentStatus,
      timeline: [
        { status: 'pending', note: 'Booking request submitted by customer.', timestamp: createdAt, actorRole: 'customer' },
        ...(status !== 'pending' && status !== 'cancelled' && status !== 'rejected'
          ? [{ status: 'confirmed' as BookingStatus, note: 'Booking accepted by catering manager.', timestamp: createdAt, actorRole: 'manager' as UserRole }]
          : []),
        ...(status === 'preparation' || status === 'in_progress' || status === 'completed'
          ? [{ status: 'preparation' as BookingStatus, note: 'Ingredient sourcing and kitchen prep started.', timestamp: createdAt, actorRole: 'manager' as UserRole }]
          : []),
        ...(status === 'in_progress' || status === 'completed'
          ? [{ status: 'in_progress' as BookingStatus, note: 'On-site catering service underway.', timestamp: createdAt, actorRole: 'manager' as UserRole }]
          : []),
        ...(status === 'completed'
          ? [{ status: 'completed' as BookingStatus, note: 'Event completed. Full payment now unlocked.', timestamp: createdAt, actorRole: 'manager' as UserRole }]
          : []),
      ],
      createdAt,
      updatedAt: createdAt,
    });

    this.bookings = [
      makeBooking('bk_1', 'CP-A1B2C3', cust1, this.packages[0], 220, 'Wedding Reception', '2026-07-28', 'Sena Malancha Hall, Dhaka', 'completed', 'paid', '2026-07-12T09:00:00.000Z'),
      makeBooking('bk_2', 'CP-D4E5F6', cust2, this.packages[1], 65, 'Annual Summit', '2026-08-22', 'Gulshan Tower Conference Level', 'completed', 'paid', '2026-08-06T10:30:00.000Z'),
      makeBooking('bk_3', 'CP-G7H8I9', cust3, this.packages[2], 80, '30th Birthday Party', '2026-09-18', 'Banani Rooftop Lounge', 'completed', 'paid', '2026-09-02T14:00:00.000Z'),
      makeBooking('bk_4', 'CP-J1K2L3', cust4, this.packages[3], 90, 'Garden Anniversary', '2026-10-14', 'Dhanmondi Lake Terrace', 'completed', 'paid', '2026-10-01T11:20:00.000Z'),
      makeBooking('bk_5', 'CP-M4N5O6', cust1, this.packages[4], 60, 'Family Reunion', '2026-11-11', 'Uttara Residence Lawn', 'completed', 'paid', '2026-10-28T13:15:00.000Z'),
      makeBooking('bk_6', 'CP-P7Q8R9', cust2, this.packages[5], 140, 'Nikah Luncheon', '2026-12-08', 'Army Golf Club Lawn', 'completed', 'unpaid', '2026-11-22T09:40:00.000Z', 'Please keep two VIP tables seated with dedicated servers.'),
      makeBooking('bk_7', 'CP-S1T2U3', cust3, this.packages[7], 180, 'Winter Gala Reception', '2027-01-16', 'International Convention City, Dhaka', 'preparation', 'unpaid', '2026-12-04T15:00:00.000Z'),
      makeBooking('bk_8', 'CP-V4W5X6', cust4, this.packages[1], 45, 'Product Strategy Day', '2027-01-10', 'Banani Tech Hub, Floor 9', 'confirmed', 'unpaid', '2026-12-10T10:00:00.000Z'),
      makeBooking('bk_9', 'CP-Y7Z8A1', cust1, this.packages[3], 75, 'New Year Rooftop BBQ', '2027-01-24', 'Gulshan 1 Sky Garden', 'in_progress', 'unpaid', '2026-12-15T17:30:00.000Z'),
      makeBooking('bk_10', 'CP-B2C3D4', cust2, this.packages[2], 50, 'Milestone Birthday', '2027-02-05', 'Bashundhara Club Lounge', 'pending', 'unpaid', '2026-12-22T12:10:00.000Z'),
    ];

    this.transactions = [
      {
        id: 'txn_1',
        transactionId: 'CP-TXN-7F2A91B0',
        bookingId: 'bk_1',
        bookingCode: 'CP-A1B2C3',
        customerId: cust1.id,
        customerName: cust1.name,
        managerId: mgr1.id,
        managerName: mgr1.name,
        businessName: mgr1.businessName!,
        packageName: this.packages[0].name,
        amount: 209000,
        method: 'SSLCommerz',
        status: 'paid',
        gatewayReference: 'SSL-20260729-88412',
        verifiedAt: '2026-07-29T10:00:00.000Z',
        createdAt: '2026-07-29T09:58:00.000Z',
      },
      {
        id: 'txn_2',
        transactionId: 'CP-TXN-4E9C20A1',
        bookingId: 'bk_2',
        bookingCode: 'CP-D4E5F6',
        customerId: cust2.id,
        customerName: cust2.name,
        managerId: mgr2.id,
        managerName: mgr2.name,
        businessName: mgr2.businessName!,
        packageName: this.packages[1].name,
        amount: 40300,
        method: 'Stripe',
        status: 'paid',
        gatewayReference: 'pi_3N8xTablecraft90',
        verifiedAt: '2026-08-23T11:30:00.000Z',
        createdAt: '2026-08-23T11:28:00.000Z',
      },
      {
        id: 'txn_3',
        transactionId: 'CP-TXN-9B1D55C4',
        bookingId: 'bk_3',
        bookingCode: 'CP-G7H8I9',
        customerId: cust3.id,
        customerName: cust3.name,
        managerId: mgr2.id,
        managerName: mgr2.name,
        businessName: mgr2.businessName!,
        packageName: this.packages[2].name,
        amount: 39200,
        method: 'bKash',
        status: 'paid',
        gatewayReference: 'BK-9012388471',
        verifiedAt: '2026-09-19T16:10:00.000Z',
        createdAt: '2026-09-19T16:08:00.000Z',
      },
      {
        id: 'txn_4',
        transactionId: 'CP-TXN-3C7A11E8',
        bookingId: 'bk_4',
        bookingCode: 'CP-J1K2L3',
        customerId: cust4.id,
        customerName: cust4.name,
        managerId: mgr3.id,
        managerName: mgr3.name,
        businessName: mgr3.businessName!,
        packageName: this.packages[3].name,
        amount: 70200,
        method: 'Card',
        status: 'paid',
        gatewayReference: 'CRD-20261015-4410',
        verifiedAt: '2026-10-15T14:20:00.000Z',
        createdAt: '2026-10-15T14:18:00.000Z',
      },
      {
        id: 'txn_5',
        transactionId: 'CP-TXN-6A2F84D9',
        bookingId: 'bk_5',
        bookingCode: 'CP-M4N5O6',
        customerId: cust1.id,
        customerName: cust1.name,
        managerId: mgr3.id,
        managerName: mgr3.name,
        businessName: mgr3.businessName!,
        packageName: this.packages[4].name,
        amount: 27600,
        method: 'SSLCommerz',
        status: 'paid',
        gatewayReference: 'SSL-20261112-30291',
        verifiedAt: '2026-11-12T09:45:00.000Z',
        createdAt: '2026-11-12T09:43:00.000Z',
      },
    ];

    this.reviews = [
      {
        id: 'rev_1',
        bookingId: 'bk_1',
        packageId: 'pkg_royal_kacchi',
        packageName: 'Royal Saffron Wedding Banquet',
        customerId: cust1.id,
        customerName: 'Farhana Chowdhury',
        eventType: 'Wedding Reception · 220 Guests',
        rating: 5,
        comment: 'Every platter arrived steaming and beautifully plated. Knowing we only paid the exact fixed per-person total after our reception wrapped removed all stress.',
        createdAt: '2026-07-30T10:00:00.000Z',
      },
      {
        id: 'rev_2',
        bookingId: 'bk_2',
        packageId: 'pkg_exec_summit',
        packageName: 'Executive Summit Buffet',
        customerId: cust2.id,
        customerName: 'Rafin Ahmed',
        eventType: 'Annual Summit · 65 Guests',
        rating: 5,
        comment: 'Setup finished thirty minutes before our keynote ended. Dietary cards were spotless, and accounting received one clean verified invoice.',
        createdAt: '2026-08-24T12:15:00.000Z',
      },
      {
        id: 'rev_3',
        bookingId: 'bk_3',
        packageId: 'pkg_birthday_soiree',
        packageName: 'Birthday Soiree Tasting Bar',
        customerId: cust3.id,
        customerName: 'Mehnaz Karim',
        eventType: '30th Birthday · 80 Guests',
        rating: 5,
        comment: 'The CaterPro Assistant matched our 40,000 BDT budget on the first message. The dessert station looked like an editorial magazine shoot.',
        createdAt: '2026-09-20T18:00:00.000Z',
      },
      {
        id: 'rev_4',
        bookingId: 'bk_4',
        packageId: 'pkg_garden_ember',
        packageName: 'Twilight Garden Live BBQ',
        customerId: cust4.id,
        customerName: 'Sabbir Hossain',
        eventType: 'Garden Anniversary · 90 Guests',
        rating: 5,
        comment: 'Live charcoal prawns and warm flatbreads kept guests coming back all evening. Smooth progress tracking from preparation through service.',
        createdAt: '2026-10-16T09:30:00.000Z',
      },
    ];
  }

  public createBookingRecord(input: {
    customer: StoredUser;
    pkg: CateringPackage;
    guestCount: number;
    eventType: string;
    eventDate: string;
    eventLocation: string;
    customerPhone: string;
    specialInstructions: string;
  }): Booking {
    const now = new Date().toISOString();
    const booking: Booking = {
      id: generateSafeId('bk'),
      bookingCode: generateBookingCode(),
      customerId: input.customer.id,
      customerName: input.customer.name,
      customerEmail: input.customer.email,
      customerPhone: input.customerPhone,
      managerId: input.pkg.managerId,
      managerName: input.pkg.managerName,
      businessName: input.pkg.businessName,
      packageId: input.pkg.id,
      packageName: input.pkg.name,
      packageImage: input.pkg.imageUrl,
      categoryName: input.pkg.categoryName,
      menuSnapshot: input.pkg.menuItems.map((m) => ({ ...m })),
      pricePerPerson: input.pkg.pricePerPerson,
      guestCount: input.guestCount,
      // Strict server-side calculation prevents frontend tampering
      totalAmount: input.pkg.pricePerPerson * input.guestCount,
      eventType: input.eventType,
      eventDate: input.eventDate,
      eventLocation: input.eventLocation,
      specialInstructions: input.specialInstructions,
      status: 'pending',
      paymentStatus: 'unpaid',
      timeline: [
        {
          status: 'pending',
          note: 'Booking request submitted. Awaiting catering manager confirmation.',
          timestamp: now,
          actorRole: 'customer',
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    this.bookings.unshift(booking);
    this.createNotification(
      input.customer.id,
      'Booking request submitted',
      `${booking.bookingCode} for ${booking.packageName} (${booking.totalAmount.toLocaleString()} BDT) is pending review.`,
      'info',
      `/dashboard/customer/bookings/${booking.id}`,
    );
    this.createNotification(
      input.pkg.managerId,
      'New booking request received',
      `${input.customer.name} requested ${booking.packageName} for ${booking.guestCount} guests.`,
      'info',
      '/dashboard/manager/bookings',
    );
    return booking;
  }

  public recordVerifiedPayment(booking: Booking, method: PaymentTransaction['method']): PaymentTransaction {
    const existingPaid = this.transactions.find(
      (t) => t.bookingId === booking.id && t.status === 'paid',
    );
    if (existingPaid) {
      throw new Error('This booking has already been paid.');
    }
    const now = new Date().toISOString();
    const txn: PaymentTransaction = {
      id: generateSafeId('txn'),
      transactionId: generateTransactionCode(),
      bookingId: booking.id,
      bookingCode: booking.bookingCode,
      customerId: booking.customerId,
      customerName: booking.customerName,
      managerId: booking.managerId,
      managerName: booking.managerName,
      businessName: booking.businessName,
      packageName: booking.packageName,
      amount: booking.totalAmount,
      method,
      status: 'paid',
      gatewayReference: `${method.toUpperCase().slice(0, 3)}-${Date.now()}`,
      verifiedAt: now,
      createdAt: now,
    };
    this.transactions.unshift(txn);
    booking.paymentStatus = 'paid';
    booking.updatedAt = now;

    this.createNotification(
      booking.customerId,
      'Payment verified',
      `Payment of ${txn.amount.toLocaleString()} BDT (${txn.transactionId}) is confirmed. You may now leave a review.`,
      'success',
      `/dashboard/customer/bookings/${booking.id}`,
    );
    this.createNotification(
      booking.managerId,
      'Payment received',
      `${booking.customerName} completed payment of ${txn.amount.toLocaleString()} BDT for ${booking.bookingCode}.`,
      'success',
      '/dashboard/manager/payments',
    );
    return txn;
  }
}

export const store = new CaterProStore();
export const HERO_BANNER_IMAGE = IMG.hero;
