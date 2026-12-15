import assert from "node:assert";
import {
  isValidAddress,
  isProfileOnboardingRequired,
  getOnboardingStep,
  shouldRedirectToOnboarding
} from "../utils/onboardingHelper.js";

console.log("==================================================");
console.log("RUNNING MANDATORY CUSTOMER ONBOARDING TEST SUITE");
console.log("==================================================\n");

let passed = 0;
let total = 0;

function runTest(description, testFn) {
  total++;
  try {
    testFn();
    console.log(`✅ [PASS] ${description}`);
    passed++;
  } catch (err) {
    console.error(`❌ [FAIL] ${description}`);
    console.error(err);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------
// TEST 1: New email/password customer
// ---------------------------------------------------------
runTest("Test 1: New email/password customer -> onboarding appears (step 1)", () => {
  const newEmailCustomer = {
    id: "user-1",
    role: "customer",
    full_name: null,
    name: "",
    phone: null,
    addresses: []
  };

  assert.strictEqual(isProfileOnboardingRequired(newEmailCustomer), true);
  assert.strictEqual(getOnboardingStep(newEmailCustomer), 1);
});

// ---------------------------------------------------------
// TEST 2: New Google customer
// ---------------------------------------------------------
runTest("Test 2: New Google customer (name from Google, no phone or address) -> onboarding appears", () => {
  const newGoogleCustomer = {
    id: "user-google-1",
    role: "customer",
    full_name: "Sathwik Naga",
    name: "Sathwik Naga",
    phone: null,
    addresses: []
  };

  assert.strictEqual(isProfileOnboardingRequired(newGoogleCustomer), true);
  // Name is present, but phone is missing -> must collect phone
  assert.strictEqual(getOnboardingStep(newGoogleCustomer), 1);
});

// ---------------------------------------------------------
// TEST 3: New OAuth customer
// ---------------------------------------------------------
runTest("Test 3: New OAuth customer -> onboarding appears", () => {
  const newOAuthCustomer = {
    id: "user-oauth-1",
    role: "customer",
    full_name: null,
    name: "OAuth User",
    phone: "",
    addresses: []
  };

  assert.strictEqual(isProfileOnboardingRequired(newOAuthCustomer), true);
  assert.strictEqual(getOnboardingStep(newOAuthCustomer), 1);
});

// ---------------------------------------------------------
// TEST 4: Google user already has name/email -> still asks for required phone/address
// ---------------------------------------------------------
runTest("Test 4: Google user already has name/email -> still requires phone and delivery address", () => {
  const googleUser = {
    id: "user-google-2",
    role: "customer",
    full_name: "Devi Prasanna",
    name: "Devi Prasanna",
    phone: "",
    addresses: []
  };

  // Must NOT consider complete just because Google provides name/email
  assert.strictEqual(isProfileOnboardingRequired(googleUser), true);
  assert.strictEqual(getOnboardingStep(googleUser), 1);

  // If user completes phone:
  googleUser.phone = "9876543210";
  assert.strictEqual(isProfileOnboardingRequired(googleUser), true);
  assert.strictEqual(getOnboardingStep(googleUser), 2); // Now on Address step
});

// ---------------------------------------------------------
// TEST 5: Existing complete customer
// ---------------------------------------------------------
runTest("Test 5: Existing complete customer -> goes directly to normal application (onboardingRequired = false)", () => {
  const completeCustomer = {
    id: "user-complete-1",
    role: "customer",
    full_name: "Bhanni Kumar",
    name: "Bhanni Kumar",
    phone: "9876543210",
    addresses: [
      {
        fullName: "Bhanni Kumar",
        phone: "9876543210",
        addressLine1: "Flat 402, Lotus Residency",
        addressLine2: "Beside Shiva Temple",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
        addressType: "Home"
      }
    ]
  };

  assert.strictEqual(isProfileOnboardingRequired(completeCustomer), false);
  assert.strictEqual(getOnboardingStep(completeCustomer), 3);
});

// ---------------------------------------------------------
// TEST 6: Existing customer without address
// ---------------------------------------------------------
runTest("Test 6: Existing customer without address -> goes directly to Address step (step 2)", () => {
  const customerNoAddress = {
    id: "user-no-addr",
    role: "customer",
    full_name: "Ravi Teja",
    name: "Ravi Teja",
    phone: "9123456789",
    addresses: []
  };

  assert.strictEqual(isProfileOnboardingRequired(customerNoAddress), true);
  assert.strictEqual(getOnboardingStep(customerNoAddress), 2);
});

// ---------------------------------------------------------
// TEST 7: Existing customer without phone
// ---------------------------------------------------------
runTest("Test 7: Existing customer without phone -> goes to Profile step (step 1)", () => {
  const customerNoPhone = {
    id: "user-no-phone",
    role: "customer",
    full_name: "Anita Sharma",
    name: "Anita Sharma",
    phone: "",
    addresses: [
      {
        fullName: "Anita Sharma",
        phone: "9876543210",
        addressLine1: "12-3-45 Main Street",
        city: "Vijayawada",
        state: "Andhra Pradesh",
        pincode: "520001"
      }
    ]
  };

  assert.strictEqual(isProfileOnboardingRequired(customerNoPhone), true);
  assert.strictEqual(getOnboardingStep(customerNoPhone), 1);
});

// ---------------------------------------------------------
// TEST 8: Existing customer with profile but missing multiple fields
// ---------------------------------------------------------
runTest("Test 8: Existing customer missing multiple fields -> starts at the first incomplete step (step 1)", () => {
  const missingMultiple = {
    id: "user-missing-all",
    role: "customer",
    full_name: "",
    phone: "",
    addresses: []
  };

  assert.strictEqual(isProfileOnboardingRequired(missingMultiple), true);
  assert.strictEqual(getOnboardingStep(missingMultiple), 1);
});

// ---------------------------------------------------------
// TEST 9: Refresh during onboarding
// ---------------------------------------------------------
runTest("Test 9: Refresh during onboarding -> correct state is restored from loaded database profile", () => {
  // Scenario: User completed step 1 (name + phone saved), refreshed page before step 2
  const midOnboardingProfile = {
    id: "user-mid-1",
    role: "customer",
    full_name: "Sunitha Rao",
    phone: "9988776655",
    addresses: []
  };

  // Re-evaluating fresh profile restores requirement and exact step 2
  assert.strictEqual(isProfileOnboardingRequired(midOnboardingProfile), true);
  assert.strictEqual(getOnboardingStep(midOnboardingProfile), 2);
});

// ---------------------------------------------------------
// TEST 10: Manually navigate to /home or storefront while onboarding is incomplete
// ---------------------------------------------------------
runTest("Test 10: Manually navigate to /home or storefront while incomplete -> redirected to /onboarding", () => {
  const incompleteCustomer = {
    id: "user-inc-1",
    role: "customer",
    full_name: "Test User",
    phone: "9123456780",
    addresses: []
  };

  const storefrontPaths = ["/", "/home", "/shop", "/categories", "/products/garland-1", "/checkout", "/profile"];

  storefrontPaths.forEach(path => {
    const shouldRedirect = shouldRedirectToOnboarding({
      user: { id: "user-inc-1" },
      profile: incompleteCustomer,
      loading: false,
      pathname: path
    });
    assert.strictEqual(shouldRedirect, true, `Expected redirect to /onboarding for path: ${path}`);
  });

  // Allowed onboarding route itself must NOT redirect (no redirect loop)
  const onOnboardingPage = shouldRedirectToOnboarding({
    user: { id: "user-inc-1" },
    profile: incompleteCustomer,
    loading: false,
    pathname: "/onboarding"
  });
  assert.strictEqual(onOnboardingPage, false, "Must not redirect when already on /onboarding");
});

// ---------------------------------------------------------
// TEST 11: Logout and login with another account -> no stale data
// ---------------------------------------------------------
runTest("Test 11: Switch accounts -> independent profile evaluation without stale data", () => {
  const user1 = {
    id: "user-1",
    role: "customer",
    full_name: "User One",
    phone: "9000000001",
    addresses: []
  };

  const user2 = {
    id: "user-2",
    role: "customer",
    full_name: "User Two",
    phone: "9000000002",
    addresses: [
      {
        addressLine1: "Door 12",
        city: "Guntur",
        state: "Andhra Pradesh",
        pincode: "522001"
      }
    ]
  };

  // User 1 requires onboarding
  assert.strictEqual(isProfileOnboardingRequired(user1), true);
  assert.strictEqual(getOnboardingStep(user1), 2);

  // User 2 is complete
  assert.strictEqual(isProfileOnboardingRequired(user2), false);
  assert.strictEqual(getOnboardingStep(user2), 3);
});

// ---------------------------------------------------------
// TEST 12: Admin login -> NOT blocked by customer onboarding
// ---------------------------------------------------------
runTest("Test 12: Admin login -> NOT blocked by customer onboarding", () => {
  const adminProfile = {
    id: "admin-user",
    role: "admin",
    full_name: "Store Administrator",
    phone: null,
    addresses: [] // Admins don't need delivery addresses
  };

  assert.strictEqual(isProfileOnboardingRequired(adminProfile), false);

  const shouldRedirectAdmin = shouldRedirectToOnboarding({
    user: { id: "admin-user", role: "admin" },
    profile: adminProfile,
    loading: false,
    pathname: "/admin"
  });
  assert.strictEqual(shouldRedirectAdmin, false);

  const shouldRedirectAdminOnHome = shouldRedirectToOnboarding({
    user: { id: "admin-user", role: "admin" },
    profile: adminProfile,
    loading: false,
    pathname: "/"
  });
  assert.strictEqual(shouldRedirectAdminOnHome, false);
});

// ---------------------------------------------------------
// TEST 13: Google OAuth callback -> onboarding check before redirect
// ---------------------------------------------------------
runTest("Test 13: Google OAuth callback -> triggers onboarding requirement check", () => {
  // OAuth returns synced profile
  const oauthProfile = {
    id: "oauth-user-id",
    role: "customer",
    full_name: "Google Authenticated User",
    phone: null, // Google does not supply phone
    addresses: [] // Google does not supply delivery address
  };

  const needsOnboard = isProfileOnboardingRequired(oauthProfile);
  assert.strictEqual(needsOnboard, true);
  assert.strictEqual(getOnboardingStep(oauthProfile), 1);
});

// ---------------------------------------------------------
// TEST 14: Session restoration after browser refresh
// ---------------------------------------------------------
runTest("Test 14: Session restoration after browser refresh -> recalculates from DB state", () => {
  // Restored session from Supabase
  const restoredProfile = {
    id: "restored-user",
    role: "customer",
    full_name: "Lakshmi Narayana",
    phone: "9848022338",
    addresses: [
      {
        addressLine1: "House 5/1, Temple Road",
        city: "Tirupati",
        state: "Andhra Pradesh",
        pincode: "517501"
      }
    ]
  };

  assert.strictEqual(isProfileOnboardingRequired(restoredProfile), false);
  assert.strictEqual(getOnboardingStep(restoredProfile), 3);
  assert.strictEqual(
    shouldRedirectToOnboarding({
      user: { id: "restored-user" },
      profile: restoredProfile,
      loading: false,
      pathname: "/shop"
    }),
    false
  );
});

console.log("\n==================================================");
console.log(`TEST SUMMARY: ${passed} / ${total} TESTS PASSED`);
console.log("==================================================");
