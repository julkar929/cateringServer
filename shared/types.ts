export type UserRole = 'admin' | 'manager' | 'customer';

export type BookingStatus =
  | 'pending'
  | 'confirmed'
  | 'preparation'
  | 'in_progress'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export type PaymentStatus = 'unpaid' | 'pending' | 'paid' | 'failed' | 'refunded';

export type FoodCategory = 'Appetizer' | 'Main Course' | 'Side Dish' | 'Dessert' | 'Beverage';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  phone?: string;
  address?: string;
  avatarUrl?: string;
  businessName?: string;
  businessDescription?: string;
  businessImage?: string;
  isActive: boolean;
  createdAt: string;
}

export interface CateringCategory {
  id: string;
  name: string;
  slug: string;
  description: string;
  imageUrl: string;
  createdAt: string;
}

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  category: FoodCategory;
  imageUrl?: string;
}

export interface CateringPackage {
  id: string;
  managerId: string;
  managerName: string;
  businessName: string;
  businessAddress?: string;
  businessPhone?: string;
  name: string;
  description: string;
  categoryId: string;
  categoryName: string;
  imageUrl: string;
  pricePerPerson: number;
  minGuests: number;
  menuItems: MenuItem[];
  additionalInfo: string;
  featured: boolean;
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BookingTimelineEntry {
  status: BookingStatus;
  note: string;
  timestamp: string;
  actorRole: UserRole;
}

export interface Booking {
  id: string;
  bookingCode: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  managerId: string;
  managerName: string;
  businessName: string;
  packageId: string;
  packageName: string;
  packageImage: string;
  categoryName: string;
  menuSnapshot: MenuItem[];
  pricePerPerson: number;
  guestCount: number;
  totalAmount: number;
  eventType: string;
  eventDate: string;
  eventLocation: string;
  specialInstructions: string;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  reportedIssue?: string;
  timeline: BookingTimelineEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface PaymentTransaction {
  id: string;
  transactionId: string;
  bookingId: string;
  bookingCode: string;
  customerId: string;
  customerName: string;
  managerId: string;
  managerName: string;
  businessName: string;
  packageName: string;
  amount: number;
  method: 'SSLCommerz' | 'Stripe' | 'Card' | 'bKash';
  status: PaymentStatus;
  gatewayReference: string;
  verifiedAt?: string;
  createdAt: string;
}

export interface Review {
  id: string;
  bookingId: string;
  packageId: string;
  packageName: string;
  customerId: string;
  customerName: string;
  eventType: string;
  rating: number;
  comment: string;
  createdAt: string;
}

export interface AppNotification {
  id: string;
  userId: string;
  title: string;
  message: string;
  type: 'info' | 'success' | 'warning';
  read: boolean;
  link?: string;
  createdAt: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  minAvailablePrice?: number;
  maxAvailablePrice?: number;
}

export interface MonthlyRevenuePoint {
  month: string;
  revenue: number;
  bookings: number;
}

export interface StatusDistributionPoint {
  status: string;
  label: string;
  count: number;
}

export interface PopularPackageStat {
  packageId: string;
  packageName: string;
  categoryName: string;
  bookingsCount: number;
  totalGuests: number;
  revenue: number;
}

export interface ManagerPerformanceStat {
  managerId: string;
  businessName: string;
  totalPackages: number;
  totalBookings: number;
  completedEvents: number;
  revenueReceived: number;
}

export interface AdminAnalytics {
  totalCustomers: number;
  totalManagers: number;
  totalPackages: number;
  totalBookings: number;
  completedEvents: number;
  awaitingPaymentCount: number;
  awaitingPaymentAmount: number;
  totalRevenueReceived: number;
  monthlyRevenue: MonthlyRevenuePoint[];
  statusDistribution: StatusDistributionPoint[];
  popularPackages: PopularPackageStat[];
  managerPerformance: ManagerPerformanceStat[];
}

export interface ManagerAnalytics {
  totalPackages: number;
  totalBookingRequests: number;
  pendingRequests: number;
  confirmedBookings: number;
  completedEvents: number;
  totalRevenueProjected: number;
  totalRevenueReceived: number;
  successfulTransactions: number;
  awaitingPaymentCount: number;
  awaitingPaymentAmount: number;
  monthlyRevenue: MonthlyRevenuePoint[];
  statusDistribution: StatusDistributionPoint[];
  popularPackages: PopularPackageStat[];
}

export interface CustomerAnalytics {
  totalBookings: number;
  pendingRequests: number;
  confirmedBookings: number;
  completedEvents: number;
  awaitingPaymentCount: number;
  totalAmountPaid: number;
  wishlistCount: number;
}

export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  eventType: string;
  message: string;
  createdAt: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
}
