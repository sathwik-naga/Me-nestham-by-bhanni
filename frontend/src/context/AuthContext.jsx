import React, { createContext, useContext, useState, useEffect, useCallback } from "react";
import { supabase } from "../lib/supabase";
import { api } from "../services/api";
import { authService } from "../services/auth";
import { clearAuthSession } from "../utils/authHelper";
import { trackAuth } from "../services/analytics/analytics";

import { db } from "../services/db";
import { 
  isValidAddress, 
  isProfileOnboardingRequired, 
  getOnboardingStep, 
  shouldRedirectToOnboarding 
} from "../utils/onboardingHelper";

export { 
  isValidAddress, 
  isProfileOnboardingRequired, 
  getOnboardingStep, 
  shouldRedirectToOnboarding 
};

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authNotification, setAuthNotification] = useState(null);
  const [onboardingRequired, setOnboardingRequired] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState(1);

  // Helper to generate a bulletproof avatar URL fallback hierarchy
  const getAvatarUrl = (authUser, profileData) => {
    if (authUser?.user_metadata?.avatar_url) return authUser.user_metadata.avatar_url;
    if (authUser?.user_metadata?.picture) return authUser.user_metadata.picture;
    if (profileData?.avatar_url) return profileData.avatar_url;
    if (profileData?.avatar) return profileData.avatar;

    const name = profileData?.full_name || authUser?.user_metadata?.full_name || authUser?.email?.split("@")[0] || "User";
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=8A2BE2&color=fff&bold=true`;
  };

  /**
   * Dedicated Atomic Profile Synchronization Engine
   * Executes atomic DB fetch to sync profiles table and addresses
   */
  const syncUserProfile = useCallback(async (authUser, providerName = "google") => {
    if (!authUser) return null;

    const email = authUser.email || "";
    const metaFullName = authUser.user_metadata?.full_name || authUser.user_metadata?.name || email.split("@")[0] || "";
    const avatarUrl = authUser.user_metadata?.avatar_url || authUser.user_metadata?.picture || null;
    const metaPhone = authUser.user_metadata?.phone || authUser.phone || "";
    const now = new Date().toISOString();

    let dbProfile = null;

    try {
      // 1. Fetch current profile from public.profiles
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", authUser.id)
        .maybeSingle();

      if (!error && data) {
        dbProfile = data;
      }
    } catch (err) {
      console.warn("Supabase profiles table fetch warning:", err);
    }

    // 2. Fetch role & full record via backend /auth/me or DB profile
    let role = dbProfile?.role || "customer";
    let phoneNum = dbProfile?.phone || metaPhone;

    try {
      const result = await api.get("/auth/me");
      if (result && result.status === "success" && result.data?.profile) {
        const backendProfile = result.data.profile;
        role = backendProfile.role || role;
        phoneNum = backendProfile.phone || phoneNum;
      }
    } catch (backendErr) {
      console.warn("Backend auth/me verification offline or using local state:", backendErr);
    }

    // 3. Hydrate addresses from Supabase user_metadata or local customer store
    let userAddresses = [];
    if (Array.isArray(authUser.user_metadata?.addresses) && authUser.user_metadata.addresses.length > 0) {
      userAddresses = authUser.user_metadata.addresses;
      try {
        const cust = authService.getUserProfile(authUser.id);
        if (cust) {
          cust.addresses = userAddresses;
          db.saveCustomer(cust);
        }
      } catch (e) {}
    } else {
      try {
        const cust = authService.getUserProfile(authUser.id);
        userAddresses = cust?.addresses || [];
      } catch (e) {
        userAddresses = [];
      }
    }

    const resolvedName = dbProfile?.full_name || metaFullName || "";

    const mergedProfile = {
      id: authUser.id,
      email,
      full_name: resolvedName,
      name: resolvedName,
      role,
      phone: phoneNum,
      provider: providerName,
      avatar_url: getAvatarUrl(authUser, dbProfile),
      avatar: getAvatarUrl(authUser, dbProfile),
      addresses: userAddresses,
      created_at: dbProfile?.created_at || now,
      updated_at: dbProfile?.updated_at || now
    };

    const userObj = {
      id: authUser.id,
      email,
      name: mergedProfile.name,
      role: mergedProfile.role,
      phone: mergedProfile.phone,
      avatar: mergedProfile.avatar
    };

    setUser(userObj);
    setProfile(mergedProfile);
    localStorage.setItem("mn_current_user", JSON.stringify(userObj));

    // Automated Onboarding Requirement Check:
    const req = isProfileOnboardingRequired(mergedProfile);
    const step = getOnboardingStep(mergedProfile);
    setOnboardingRequired(req);
    setOnboardingStep(step);

    return mergedProfile;
  }, []);

  /**
   * Universal Extensible OAuth Provider Sign-In
   */
  const signInWithProvider = async (provider = "google") => {
    setLoading(true);
    setAuthNotification(null);
    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          queryParams: {
            access_type: "offline",
            prompt: "consent"
          }
        }
      });

      if (error) throw error;
      return data;
    } catch (err) {
      console.error(`${provider} OAuth failure:`, err);
      setAuthNotification({ type: "error", message: err.message || `Failed to sign in with ${provider}` });
      setLoading(false);
      throw err;
    }
  };

  const [pending2FA, setPending2FA] = useState(null);

  const signInWithGoogle = () => signInWithProvider("google");

  /**
   * Email / Password Login with 2FA Waterfall Interception
   */
  const signInWithEmail = async (email, password) => {
    setLoading(true);
    setAuthNotification(null);
    try {
      let authUser = null;
      let authSession = null;
      let backendErr = null;

      // 1. Authenticate via Backend 2FA Waterfall Endpoint
      try {
        const response = await api.post('/auth/login', { email, password });

        if (response && response.data?.require2FA) {
          // Pause login lifecycle, set pending2FA state, DO NOT grant full access token yet
          setPending2FA({
            pendingToken: response.data.pendingToken,
            email: response.data.email,
          });
          setLoading(false);
          return { require2FA: true, email: response.data.email };
        }

        if (response?.data?.session) {
          authSession = response.data.session;
          authUser = response.data.user;
        }
      } catch (err) {
        backendErr = err;
      }

      // If backend direct endpoint was unreachable or errored, try direct Supabase auth
      if (!authSession) {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) {
          const errMsg = backendErr?.response?.data?.message || error.message || "Invalid credentials.";
          throw new Error(errMsg);
        }
        authSession = data.session;
        authUser = data.user;
      }

      if (authSession && authUser) {
        setSession(authSession);
        localStorage.setItem("access_token", authSession.access_token);
        const synced = await syncUserProfile(authUser, "email");
        trackAuth("login");
        setLoading(false);
        return { user: authUser, profile: synced };
      }

      setLoading(false);
      return authUser;
    } catch (err) {
      console.error("Login failed:", err);
      setAuthNotification({ type: "error", message: err.message || "Invalid credentials." });
      setLoading(false);
      throw err;
    }
  };

  /**
   * Complete 2FA Verification and grant full application access
   */
  const submit2FAOTP = async (otpCode) => {
    if (!pending2FA?.pendingToken) {
      throw new Error("No active 2FA session found. Please sign in again.");
    }

    setLoading(true);
    try {
      const response = await api.post('/auth/verify-2fa-login', {
        pendingToken: pending2FA.pendingToken,
        otp: otpCode,
      });

      if (response && response.data?.session) {
        const { session: sess, user: authUser } = response.data;
        setSession(sess);
        localStorage.setItem("access_token", sess.access_token);
        const synced = await syncUserProfile(authUser, "email");
        setPending2FA(null);
        trackAuth("login_2fa_success");
        setLoading(false);
        return { user: authUser, profile: synced };
      }

      throw new Error("2FA verification succeeded but session token was not returned.");
    } catch (err) {
      setLoading(false);
      throw err;
    }
  };

  /**
   * Resend 2FA Email OTP Code
   */
  const resend2FAOTP = async () => {
    if (!pending2FA?.email) {
      throw new Error("No active 2FA email context found.");
    }
    return api.post('/auth/resend-email-otp', { email: pending2FA.email });
  };

  /**
   * Cancel active 2FA login session
   */
  const cancel2FA = () => {
    setPending2FA(null);
    setLoading(false);
  };

  /**
   * Email / Password Sign Up
   */
  const signUp = async (name, email, password, phone = "") => {
    setLoading(true);
    setAuthNotification(null);
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: name,
            phone
          }
        }
      });

      if (error) {
        // Fall back to backend REST register API
        const signedUser = await authService.signup(name, email, password, phone);
        setUser(signedUser);
        const synced = await syncUserProfile(signedUser, "email");
        setLoading(false);
        return { user: signedUser, profile: synced };
      }

      if (data.user) {
        let synced = null;
        if (data.session) {
          setSession(data.session);
          localStorage.setItem("access_token", data.session.access_token);
          synced = await syncUserProfile(data.user, "email");
        } else if (!data.user.email_confirmed_at) {
          setAuthNotification({
            type: "info",
            message: "Account created! Please check your email inbox to verify your account before logging in."
          });
        }
        trackAuth("signup");
        setLoading(false);
        return { user: data.user, profile: synced };
      }

      setLoading(false);
      return data.user;
    } catch (err) {
      console.error("Sign up failed:", err);
      setAuthNotification({ type: "error", message: err.message || "Registration failed." });
      setLoading(false);
      throw err;
    }
  };

  /**
   * Universal Sign Out
   */
  const signOut = async () => {
    setLoading(true);
    try {
      await supabase.auth.signOut();
      await authService.logout().catch(() => null);
    } catch (err) {
      console.error("Error during sign out:", err);
    } finally {
      clearAuthSession();
      setUser(null);
      setSession(null);
      setProfile(null);
      setOnboardingRequired(false);
      setOnboardingStep(1);
      setLoading(false);
      trackAuth("logout");
    }
  };

  /**
   * Revoke all active sessions globally across all devices
   */
  const revokeAllSessions = async () => {
    setLoading(true);
    try {
      await api.post('/auth/revoke-all-sessions');
      setAuthNotification({ type: "success", message: "All active sessions across devices have been revoked." });
    } catch (err) {
      console.error("Failed to revoke global sessions:", err);
      throw err;
    } finally {
      await signOut();
    }
  };

  const refreshSession = async () => {
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (error) throw error;
      if (data.session) {
        setSession(data.session);
        localStorage.setItem("access_token", data.session.access_token);
      }
      return data.session;
    } catch (err) {
      console.error("Failed to refresh session:", err);
      return null;
    }
  };

  // Profile mutation helpers with direct Supabase and local store synchronization
  const updateProfile = async (data) => {
    if (!user) return;
    const fullName = data.full_name || data.name || profile?.full_name || profile?.name || "";
    const phone = data.phone !== undefined ? data.phone : (profile?.phone || "");
    const now = new Date().toISOString();

    // 1. Update public.profiles in Supabase
    try {
      await supabase
        .from("profiles")
        .update({
          full_name: fullName,
          phone,
          updated_at: now
        })
        .eq("id", user.id);
    } catch (err) {
      console.warn("Failed to update public.profiles:", err);
    }

    // 2. Update Supabase auth user metadata
    try {
      await supabase.auth.updateUser({
        data: {
          full_name: fullName,
          phone
        }
      });
    } catch (err) {
      console.warn("Failed to update auth metadata:", err);
    }

    // 3. Update local customer store
    await authService.updateProfile(user.id, {
      ...data,
      name: fullName,
      phone
    });

    const nextProfile = {
      ...profile,
      full_name: fullName,
      name: fullName,
      phone,
      updated_at: now
    };

    setProfile(nextProfile);
    const activeUser = { ...user, name: fullName, phone };
    setUser(activeUser);
    localStorage.setItem("mn_current_user", JSON.stringify(activeUser));

    // Recalculate onboarding status
    const req = isProfileOnboardingRequired(nextProfile);
    const step = getOnboardingStep(nextProfile);
    setOnboardingRequired(req);
    setOnboardingStep(step);

    return nextProfile;
  };

  const saveAddress = async (address) => {
    if (!user) return;
    const updated = await authService.saveAddress(user.id, address);
    const newAddresses = updated.addresses || [];

    // Sync addresses to Supabase auth user metadata for persistent multi-device recovery
    try {
      await supabase.auth.updateUser({
        data: { addresses: newAddresses }
      });
    } catch (err) {
      console.warn("Failed to sync addresses to auth metadata:", err);
    }

    const nextProfile = {
      ...profile,
      addresses: newAddresses
    };
    setProfile(nextProfile);

    // Recalculate onboarding status
    const req = isProfileOnboardingRequired(nextProfile);
    const step = getOnboardingStep(nextProfile);
    setOnboardingRequired(req);
    setOnboardingStep(step);

    return newAddresses;
  };

  const deleteAddress = async (addressId) => {
    if (!user) return;
    const updated = await authService.deleteAddress(user.id, addressId);
    const newAddresses = updated.addresses || [];

    try {
      await supabase.auth.updateUser({
        data: { addresses: newAddresses }
      });
    } catch (err) {
      console.warn("Failed to sync deleted address to auth metadata:", err);
    }

    const nextProfile = {
      ...profile,
      addresses: newAddresses
    };
    setProfile(nextProfile);

    // Recalculate onboarding status
    const req = isProfileOnboardingRequired(nextProfile);
    const step = getOnboardingStep(nextProfile);
    setOnboardingRequired(req);
    setOnboardingStep(step);

    return newAddresses;
  };

  // Re-check onboarding status on demand
  const recheckOnboardingStatus = useCallback((customProfile = null) => {
    const target = customProfile || profile;
    const req = isProfileOnboardingRequired(target);
    const step = getOnboardingStep(target);
    setOnboardingRequired(req);
    setOnboardingStep(step);
    return { onboardingRequired: req, onboardingStep: step };
  }, [profile]);

  // Initialize auth & listen to onAuthStateChange
  useEffect(() => {
    let isMounted = true;

    async function initAuth() {
      try {
        const { data: { session: currentSession } } = await supabase.auth.getSession();
        if (currentSession?.user) {
          if (isMounted) {
            setSession(currentSession);
            localStorage.setItem("access_token", currentSession.access_token);
            await syncUserProfile(currentSession.user, currentSession.user.app_metadata?.provider || "google");
          }
        } else {
          // Fallback check local stored session if offline
          const token = localStorage.getItem("access_token");
          const cachedUser = authService.getCurrentUser();
          if (token && cachedUser) {
            setUser(cachedUser);
            const loadedProf = authService.getUserProfile(cachedUser.id);
            setProfile(loadedProf);
            setOnboardingRequired(isProfileOnboardingRequired(loadedProf));
            setOnboardingStep(getOnboardingStep(loadedProf));
          }
        }
      } catch (err) {
        console.error("Error during initial session verification:", err);
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    initAuth();

    // Listen to Auth State Changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, newSession) => {
      if (!isMounted) return;

      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "USER_UPDATED") {
        if (newSession?.user) {
          setSession(newSession);
          localStorage.setItem("access_token", newSession.access_token);
          await syncUserProfile(newSession.user, newSession.user.app_metadata?.provider || "google");
        }
      } else if (event === "SIGNED_OUT") {
        setUser(null);
        setSession(null);
        setProfile(null);
        setOnboardingRequired(false);
        setOnboardingStep(1);
        clearAuthSession();
      }
    });

    return () => {
      isMounted = false;
      subscription?.unsubscribe();
    };
  }, [syncUserProfile]);

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        loading,
        authNotification,
        setAuthNotification,
        pending2FA,
        submit2FAOTP,
        resend2FAOTP,
        cancel2FA,
        isAdmin: profile?.role === "admin" || user?.role === "admin",
        isAuthenticated: !!user && !pending2FA,
        onboardingRequired,
        onboardingStep,
        isProfileOnboardingRequired,
        getOnboardingStep,
        recheckOnboardingStatus,
        signInWithProvider,
        signInWithGoogle,
        signInWithEmail,
        signUp,
        signOut,
        revokeAllSessions,
        refreshSession,
        syncUserProfile,

        // Backwards compatibility aliases
        login: signInWithEmail,
        signup: signUp,
        logout: signOut,
        loginWithGoogle: signInWithGoogle,
        updateProfile,
        saveAddress,
        deleteAddress
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
