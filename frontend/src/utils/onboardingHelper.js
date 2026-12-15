/**
 * Me Nestham By Bhanni - Mandatory Customer Onboarding Engine
 * Database and Address Source-of-Truth Determination
 */

/**
 * Validates if an address object satisfies all required delivery address fields:
 * - Door / House / Building Number (addressLine1)
 * - City
 * - State
 * - Pincode (valid 6-digit postal code)
 */
export const isValidAddress = (addr) => {
  if (!addr || typeof addr !== "object") return false;
  const hasLine1 = Boolean(addr.addressLine1 && addr.addressLine1.trim());
  const hasCity = Boolean(addr.city && addr.city.trim());
  const hasState = Boolean(addr.state && addr.state.trim());
  const cleanPincode = (addr.pincode ? addr.pincode.toString() : "").replace(/\D/g, "");
  const hasPincode = cleanPincode.length === 6;

  return hasLine1 && hasCity && hasState && hasPincode;
};

/**
 * Determine if mandatory customer onboarding is required.
 * 
 * Rules:
 * 1. Admin users (role === 'admin') are strictly EXEMPT from customer onboarding.
 * 2. Incomplete if profile is missing Full Name.
 * 3. Incomplete if profile is missing valid 10-digit Phone Number.
 * 4. Incomplete if user has no valid delivery address.
 * 
 * @param {object|null} profile - Customer profile object
 * @returns {boolean} true if onboarding is mandatory, false otherwise
 */
export const isProfileOnboardingRequired = (profile) => {
  if (!profile) return false; // Not yet loaded or not authenticated
  if (profile.role === "admin") return false; // Admins are never blocked

  const fullName = (profile.full_name || profile.name || "").trim();
  const cleanPhone = (profile.phone || "").replace(/\D/g, "");
  const hasName = fullName.length > 0;
  const hasPhone = cleanPhone.length >= 10;

  const hasAddress = Array.isArray(profile.addresses) && 
    profile.addresses.length > 0 && 
    profile.addresses.some(isValidAddress);

  return !hasName || !hasPhone || !hasAddress;
};

/**
 * Determines which step of onboarding to present to the customer:
 * - Step 1: Personal Details ("Complete Your Profile") if name or 10-digit phone is missing
 * - Step 2: Delivery Address ("Add Your Address") if name and phone exist, but address is missing
 * - Step 3: Complete if all required fields already exist
 * 
 * @param {object|null} profile - Customer profile object
 * @returns {number} Step 1, 2, or 3
 */
export const getOnboardingStep = (profile) => {
  if (!profile) return 1;

  const fullName = (profile.full_name || profile.name || "").trim();
  const cleanPhone = (profile.phone || "").replace(/\D/g, "");
  const hasName = fullName.length > 0;
  const hasPhone = cleanPhone.length >= 10;

  if (!hasName || !hasPhone) {
    return 1; // Step 1: Personal Details
  }

  const hasAddress = Array.isArray(profile.addresses) && 
    profile.addresses.length > 0 && 
    profile.addresses.some(isValidAddress);

  if (!hasAddress) {
    return 2; // Step 2: Delivery Address
  }

  return 3; // Step 3: Complete
};

/**
 * Determine whether a navigation route should be intercepted and redirected to /onboarding
 * 
 * @param {object} params
 * @param {object|null} params.user
 * @param {object|null} params.profile
 * @param {boolean} params.loading
 * @param {string} params.pathname
 * @returns {boolean} true if route should redirect to /onboarding
 */
export const shouldRedirectToOnboarding = ({ user, profile, loading, pathname }) => {
  if (loading) return false;
  if (!user) return false;

  const isAdmin = profile?.role === "admin" || user?.role === "admin";
  if (isAdmin) return false;

  const needsOnboard = isProfileOnboardingRequired(profile);
  if (!needsOnboard) return false;

  const allowedPaths = [
    "/onboarding",
    "/auth",
    "/auth/callback",
    "/forgot-password",
    "/reset-password"
  ];

  const isAllowed = allowedPaths.some(p => pathname === p || pathname.startsWith(`${p}/`));
  return !isAllowed;
};
