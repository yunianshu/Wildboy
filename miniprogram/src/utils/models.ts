export type Category = "WEEKLY" | "DOMESTIC" | "HOLIDAY" | "LEISURE";
export type NavigationPointKind = "DESTINATION" | "MEETING" | "BOARDING";
export interface NavigationPoint {
  id: string;
  kind: NavigationPointKind;
  label: string;
  displayName?: string | null;
  boardingPointLabel?: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
}
export interface AttendeeView {
  nickname: string;
  avatarUrl: string;
  partySize: number;
  joinedAt: string;
}
export interface AttendeeSummary {
  items: AttendeeView[];
  totalParticipants: number;
  totalUsers: number;
  // 后台设置的每行头像数；旧版服务端不返回时由页面回落到默认值。
  avatarsPerRow?: number;
  previewRows?: number;
  avatarSize?: number;
}
export interface EarlyBirdOffer {
  participantLimit: number;
  remaining: number;
  pricingMode: "REDUCTION" | "DISCOUNT";
  pricingValue: number;
  stackMember: boolean;
}
export interface RouteDetails {
  intensity?: number | null;
  scenery?: number | null;
  climbing?: number | null;
  water?: number | null;
  steps?: { time: string; text: string }[] | null;
}

export interface ActivityPriceOption {
  id: string;
  name: string;
  priceCents: number;
}
export interface Activity {
  earlyBird?: EarlyBirdOffer | null;
  priceOptions?: ActivityPriceOption[];
  categoryId?: string;
  categoryName?: string;
  boardingPoints?: string[];
  navigationPoints?: NavigationPoint[];
  id: string;
  title: string;
  category: Category;
  coverUrl: string;
  galleryUrls: string[];
  summary: string;
  description: string;
  precautions?: string;
  routeDetails?: RouteDetails | null;
  recommendedGearUrls?: string[];
  location: string;
  meetingPoint: string;
  startAt: string;
  endAt: string;
  registrationDeadline: string;
  identityRequired?: boolean;
  capacity: number;
  registeredCount: number;
  confirmedCount?: number;
  pendingPaymentCount?: number;
  status: "DRAFT" | "PUBLISHED" | "CANCELLED";
  priceCents: number;
  currency: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface ParticipantInput {
  boardingPoint?: string | null;
  priceOptionId?: string;
  participantName: string;
  idNumber: string;
  phone: string;
}
export interface Participant extends ParticipantInput {
  id: string;
  boardingPointLabel?: string;
  priceOptionName?: string;
}
export interface Registration {
  id: string;
  activityId: string;
  activityTitle: string;
  status: "CONFIRMED" | "CANCELLED";
  createdAt: string;
  participants: Participant[];
}
export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
  hasMore: boolean;
}
export interface Home {
  banners: {
    id: string;
    title: string;
    subtitle: string;
    imageUrl: string;
    activityId: string;
  }[];
  categories: { code: Category; name: string }[];
  equipment: {
    id: string;
    name: string;
    imageUrl: string;
    description: string;
    categoryName: string;
    priceCents: number;
    originalPriceCents: number;
    priceLabel: string;
  }[];
  paymentEnabled: boolean;
}
export type AccountSource = "WECHAT" | "PASSWORD" | "DEMO" | "OTHER";

export interface User {
  avatarUrl?: string | null;
  displayProfileCompleted?: boolean;
  legacyAvatarOptional?: boolean;
  id: string;
  nickname: string;
  role: string;
  accountSource?: AccountSource;
  wechatVerified?: boolean;
  realName?: string;
  phone?: string;
  profileCompleted?: boolean;
  version?: number;
}

export type RegistrationStatus = "CONFIRMED" | "CANCELLED";

export interface AuthResult {
  token: string;
  user: User;
}
export interface Product {
  variants?: { name: string; priceCents: number }[];
  defaultVariant?: string | null;
  sizes?: string[];
  colors?: string[];
  colorImages?: Record<string, string>;
  galleryUrls?: string[];
  id: string;
  name: string;
  description: string;
  imageUrl: string;
  categoryId: string;
  categoryName: string;
  priceCents: number;
  originalPriceCents: number;
  stock: number;
  soldQuantity?: number;
  status: "ON_SALE" | "OFF_SHELF";
  version: number;
  createdAt: string;
  updatedAt: string;
}
export type OrderStatus = "PENDING_PAYMENT" | "PAID" | "CONFIRMED_FREE" | "CANCELLED" | "SHIPPED" | "REFUNDED";
export interface OrderItem {
  variant?: string | null;
  size?: string | null;
  color?: string | null;
  originalPriceCents?: number;
  tierName?: string | null;
  id: string;
  productId: string;
  productName: string;
  imageUrl: string;
  priceCents: number;
  quantity: number;
}
export interface Order {
  fulfillment?: "COURIER" | "PICKUP";
  pickupInstructions?: string;
  originalTotalCents?: number;
  reconciliationRequired?: boolean;
  expiresAt?: string;
  id: string;
  orderNo: string;
  userId: string;
  totalCents: number;
  status: OrderStatus;
  recipientName: string;
  phone: string;
  address: string;
  paymentTransactionId: string | null;
  paymentInitiated: boolean;
  paidAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  items: OrderItem[];
  /** 微信电商订单（订单中心）配套：发货与确认收货信息，旧版本后端可能缺省。 */
  shippedAt?: string | null;
  receiptConfirmedAt?: string | null;
  shippingCompany?: string | null;
  shippingTrackingNo?: string | null;
}
export interface PaymentRequest {
  timeStamp: string;
  nonceStr: string;
  package: string;
  signType: string;
  paySign: string;
}

export interface ShippingAddress {
  id: string;
  recipientName: string;
  phone: string;
  address: string;
  isDefault: boolean;
}
