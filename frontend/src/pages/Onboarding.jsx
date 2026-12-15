import React, { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth, getOnboardingStep } from "../context/AuthContext";
import logo from "../assets/logo.jpeg";
import { 
  User, 
  MapPin, 
  CheckCircle2, 
  ArrowRight, 
  ChevronLeft, 
  Sparkles, 
  Phone, 
  Building2, 
  Tag, 
  Loader2, 
  ShieldCheck 
} from "lucide-react";

export default function Onboarding() {
  const navigate = useNavigate();
  const { 
    user, 
    profile, 
    loading, 
    isAdmin, 
    onboardingRequired, 
    updateProfile, 
    saveAddress 
  } = useAuth();

  // Determine starting step based on missing information in database
  const [currentStep, setCurrentStep] = useState(() => getOnboardingStep(profile));
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Step 1: Personal Details Form State
  const [personalForm, setPersonalForm] = useState({
    fullName: "",
    phone: ""
  });

  // Step 2: Address Form State
  const [addressForm, setAddressForm] = useState({
    fullName: "",
    phone: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    pincode: "",
    addressType: "Home"
  });

  // Prefill state from loaded profile whenever profile loads/changes
  useEffect(() => {
    if (profile) {
      const derivedName = profile.full_name || profile.name || user?.name || "";
      const derivedPhone = profile.phone || user?.phone || "";

      setPersonalForm(prev => ({
        fullName: prev.fullName || derivedName,
        phone: prev.phone || derivedPhone
      }));

      setAddressForm(prev => ({
        ...prev,
        fullName: prev.fullName || derivedName,
        phone: prev.phone || derivedPhone
      }));

      // Automatically determine correct step from current profile state
      const initialStep = getOnboardingStep(profile);
      setCurrentStep(prev => (prev === 3 ? 3 : initialStep));
    }
  }, [profile, user]);

  // Route Guard: If not logged in, send to auth; If already complete/admin, send to destination
  useEffect(() => {
    if (loading) return;

    if (!user) {
      navigate("/auth?redirect=/onboarding", { replace: true });
      return;
    }

    if (currentStep !== 3 && (isAdmin || !onboardingRequired)) {
      let destination = sessionStorage.getItem("redirectAfterLogin") || "/";
      if (destination.startsWith("/onboarding") || destination.startsWith("/auth")) {
        destination = "/";
      }
      sessionStorage.removeItem("redirectAfterLogin");
      navigate(destination, { replace: true });
    }
  }, [user, isAdmin, onboardingRequired, loading, navigate, currentStep]);

  // Handle Step 1 Submit (Personal Details)
  const handlePersonalSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg("");

    const trimmedName = personalForm.fullName.trim();
    const cleanPhone = personalForm.phone.replace(/\D/g, "");

    if (!trimmedName) {
      setErrorMsg("Please enter your full name.");
      return;
    }

    if (cleanPhone.length < 10) {
      setErrorMsg("Please enter a valid 10-digit phone number.");
      return;
    }

    setSubmitting(true);
    try {
      await updateProfile({
        full_name: trimmedName,
        name: trimmedName,
        phone: cleanPhone
      });

      // Keep address form contact recipient updated
      setAddressForm(prev => ({
        ...prev,
        fullName: prev.fullName || trimmedName,
        phone: prev.phone || cleanPhone
      }));

      // Advance to Step 2
      setCurrentStep(2);
    } catch (err) {
      setErrorMsg(err?.message || "Failed to save profile. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // Handle Step 2 Submit (Delivery Address)
  const handleAddressSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg("");

    const { fullName, phone, addressLine1, addressLine2, city, state, pincode, addressType } = addressForm;
    const cleanPincode = pincode.replace(/\D/g, "");
    const cleanPhone = phone.replace(/\D/g, "");

    if (!fullName.trim()) {
      setErrorMsg("Recipient contact name is required.");
      return;
    }

    if (cleanPhone.length < 10) {
      setErrorMsg("Please enter a valid 10-digit phone number for delivery.");
      return;
    }

    if (!addressLine1.trim()) {
      setErrorMsg("Door / House number, Building, and Street are required.");
      return;
    }

    if (!city.trim()) {
      setErrorMsg("City is required.");
      return;
    }

    if (!state.trim()) {
      setErrorMsg("State is required.");
      return;
    }

    if (cleanPincode.length !== 6) {
      setErrorMsg("Please enter a valid 6-digit postal pincode.");
      return;
    }

    setSubmitting(true);
    try {
      await saveAddress({
        fullName: fullName.trim(),
        phone: cleanPhone,
        addressLine1: addressLine1.trim(),
        addressLine2: addressLine2.trim() || undefined,
        city: city.trim(),
        state: state.trim(),
        pincode: cleanPincode,
        addressType: addressType || "Home"
      });

      // Step 3: Complete
      setCurrentStep(3);
    } catch (err) {
      setErrorMsg(err?.message || "Failed to save delivery address. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // Finalize Onboarding & Navigate
  const handleFinishOnboarding = useCallback(() => {
    let destination = sessionStorage.getItem("redirectAfterLogin") || "/";
    if (destination.startsWith("/onboarding") || destination.startsWith("/auth")) {
      destination = "/";
    }
    sessionStorage.removeItem("redirectAfterLogin");
    navigate(destination, { replace: true });
  }, [navigate]);

  // Auto-redirect timer on Step 3
  useEffect(() => {
    if (currentStep === 3) {
      const timer = setTimeout(() => {
        handleFinishOnboarding();
      }, 3500);
      return () => clearTimeout(timer);
    }
  }, [currentStep, handleFinishOnboarding]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-brand-bg text-brand-text">
        <Loader2 className="w-8 h-8 animate-spin text-brand-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-brand-bg py-10 px-4 sm:px-6 flex flex-col justify-center items-center font-accent">
      <div className="w-full max-w-xl">
        {/* Brand Header */}
        <div className="flex flex-col items-center mb-8 text-center">
          <div className="relative mb-3">
            <div className="absolute inset-0 rounded-full bg-brand-primary/20 animate-pulse"></div>
            <img 
              src={logo} 
              alt="Me Nestham By Bhanni" 
              className="w-16 h-16 rounded-full object-cover shadow-md relative z-10 border-2 border-brand-primary/30"
            />
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-brand-text tracking-wide">
            Me Nestham By Bhanni
          </h1>
          <p className="text-xs text-brand-text-muted mt-1">
            Handcrafted Garlands & Devotional Elegance
          </p>
        </div>

        {/* Stepper Progress Bar */}
        <div className="mb-8">
          <div className="flex items-center justify-between relative">
            <div className="absolute left-0 top-1/2 -translate-y-1/2 h-1 bg-brand-border w-full z-0"></div>
            <div 
              className="absolute left-0 top-1/2 -translate-y-1/2 h-1 bg-brand-primary transition-all duration-500 z-0"
              style={{ width: currentStep === 1 ? "0%" : currentStep === 2 ? "50%" : "100%" }}
            ></div>

            {/* Step 1 Node */}
            <div className="flex flex-col items-center relative z-10">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-xs transition-all shadow-sm ${
                currentStep >= 1 
                  ? "bg-brand-primary text-white ring-4 ring-brand-primary/20" 
                  : "bg-brand-card text-brand-text-muted border border-brand-border"
              }`}>
                {currentStep > 1 ? <CheckCircle2 size={16} /> : <User size={16} />}
              </div>
              <span className={`text-[11px] font-semibold mt-2 ${currentStep >= 1 ? "text-brand-primary" : "text-brand-text-muted"}`}>
                Profile
              </span>
            </div>

            {/* Step 2 Node */}
            <div className="flex flex-col items-center relative z-10">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-xs transition-all shadow-sm ${
                currentStep >= 2 
                  ? "bg-brand-primary text-white ring-4 ring-brand-primary/20" 
                  : "bg-brand-card text-brand-text-muted border border-brand-border"
              }`}>
                {currentStep > 2 ? <CheckCircle2 size={16} /> : <MapPin size={16} />}
              </div>
              <span className={`text-[11px] font-semibold mt-2 ${currentStep >= 2 ? "text-brand-primary" : "text-brand-text-muted"}`}>
                Address
              </span>
            </div>

            {/* Step 3 Node */}
            <div className="flex flex-col items-center relative z-10">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-xs transition-all shadow-sm ${
                currentStep === 3 
                  ? "bg-brand-primary text-white ring-4 ring-brand-primary/20" 
                  : "bg-brand-card text-brand-text-muted border border-brand-border"
              }`}>
                <CheckCircle2 size={16} />
              </div>
              <span className={`text-[11px] font-semibold mt-2 ${currentStep === 3 ? "text-brand-primary" : "text-brand-text-muted"}`}>
                Complete
              </span>
            </div>
          </div>
        </div>

        {/* Main Card Container */}
        <div className="bg-brand-card border border-brand-border/80 rounded-3xl p-6 sm:p-8 shadow-xl relative overflow-hidden backdrop-blur-md">
          {errorMsg && (
            <div className="mb-5 p-3.5 bg-red-500/10 border border-red-500/30 rounded-2xl text-xs text-red-600 dark:text-red-400 font-semibold flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
              {errorMsg}
            </div>
          )}

          {/* ======================================================== */}
          {/* STEP 1: PERSONAL DETAILS                                 */}
          {/* ======================================================== */}
          {currentStep === 1 && (
            <div>
              <div className="mb-6 text-left">
                <span className="text-[10px] font-bold uppercase tracking-wider text-brand-accent bg-brand-secondary/60 px-2.5 py-1 rounded-full border border-brand-border/50">
                  Step 1 of 2
                </span>
                <h2 className="text-xl font-bold text-brand-text mt-3">
                  Complete Your Profile
                </h2>
                <p className="text-xs text-brand-text-muted mt-1 leading-relaxed">
                  Please provide your personal contact information so we can customize your orders and keep you updated on shipments.
                </p>
              </div>

              <form onSubmit={handlePersonalSubmit} className="space-y-5 text-left">
                <div>
                  <label className="block text-xs font-semibold text-brand-text mb-1.5">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-brand-text-muted" />
                    <input
                      type="text"
                      required
                      placeholder="e.g. Padmavathi Devi"
                      value={personalForm.fullName}
                      onChange={(e) => setPersonalForm({ ...personalForm, fullName: e.target.value })}
                      className="w-full bg-brand-bg/60 border border-brand-border rounded-xl pl-10 pr-4 py-3 text-xs text-brand-text placeholder-brand-text-muted/60 focus:outline-none focus:border-brand-primary focus:ring-2 focus:ring-brand-primary/20 transition-all"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-brand-text mb-1.5">
                    Phone Number <span className="text-red-500">*</span>
                  </label>
                  <div className="relative flex">
                    <span className="inline-flex items-center px-3.5 border border-r-0 border-brand-border bg-brand-secondary/40 text-xs font-bold text-brand-text rounded-l-xl">
                      +91
                    </span>
                    <div className="relative flex-1">
                      <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-brand-text-muted" />
                      <input
                        type="tel"
                        required
                        maxLength={10}
                        placeholder="10-digit mobile number"
                        value={personalForm.phone}
                        onChange={(e) => setPersonalForm({ ...personalForm, phone: e.target.value.replace(/\D/g, "") })}
                        className="w-full bg-brand-bg/60 border border-brand-border rounded-r-xl pl-10 pr-4 py-3 text-xs text-brand-text placeholder-brand-text-muted/60 focus:outline-none focus:border-brand-primary focus:ring-2 focus:ring-brand-primary/20 transition-all"
                      />
                    </div>
                  </div>
                  <p className="text-[10px] text-brand-text-muted mt-1.5 flex items-center gap-1">
                    <ShieldCheck size={12} className="text-brand-primary" />
                    Used exclusively for delivery coordination and order OTP verification.
                  </p>
                </div>

                <div className="pt-3">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full bg-brand-primary hover:bg-brand-accent text-white font-bold py-3.5 px-6 rounded-2xl shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 text-xs"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Saving Profile...
                      </>
                    ) : (
                      <>
                        Continue to Delivery Address
                        <ArrowRight size={15} />
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* ======================================================== */}
          {/* STEP 2: DELIVERY ADDRESS                                 */}
          {/* ======================================================== */}
          {currentStep === 2 && (
            <div>
              <div className="mb-6 text-left">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-brand-accent bg-brand-secondary/60 px-2.5 py-1 rounded-full border border-brand-border/50">
                    Step 2 of 2
                  </span>
                  <button
                    type="button"
                    onClick={() => { setErrorMsg(""); setCurrentStep(1); }}
                    className="text-xs text-brand-text-muted hover:text-brand-primary font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <ChevronLeft size={14} /> Back to Profile
                  </button>
                </div>
                <h2 className="text-xl font-bold text-brand-text mt-3">
                  Add Your Address
                </h2>
                <p className="text-xs text-brand-text-muted mt-1 leading-relaxed">
                  Provide your primary shipping address for prompt delivery of handwoven garlands and spiritual artifacts.
                </p>
              </div>

              <form onSubmit={handleAddressSubmit} className="space-y-4 text-left">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-brand-text mb-1.5">
                      Recipient Name <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="Full Name"
                      value={addressForm.fullName}
                      onChange={(e) => setAddressForm({ ...addressForm, fullName: e.target.value })}
                      className="w-full bg-brand-bg/60 border border-brand-border rounded-xl px-3.5 py-2.5 text-xs text-brand-text focus:outline-none focus:border-brand-primary"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-brand-text mb-1.5">
                      Contact Phone <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="tel"
                      required
                      maxLength={10}
                      placeholder="10-digit number"
                      value={addressForm.phone}
                      onChange={(e) => setAddressForm({ ...addressForm, phone: e.target.value.replace(/\D/g, "") })}
                      className="w-full bg-brand-bg/60 border border-brand-border rounded-xl px-3.5 py-2.5 text-xs text-brand-text focus:outline-none focus:border-brand-primary"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-brand-text mb-1.5">
                    House / Flat / Door Number & Street <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Flat / House No., Apartment Name, Street or Colony"
                    value={addressForm.addressLine1}
                    onChange={(e) => setAddressForm({ ...addressForm, addressLine1: e.target.value })}
                    className="w-full bg-brand-bg/60 border border-brand-border rounded-xl px-3.5 py-2.5 text-xs text-brand-text focus:outline-none focus:border-brand-primary"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-brand-text mb-1.5">
                    Landmark / Area Details <span className="text-brand-text-muted font-normal">(Optional)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Near Temple, Opposite School, Landmark"
                    value={addressForm.addressLine2}
                    onChange={(e) => setAddressForm({ ...addressForm, addressLine2: e.target.value })}
                    className="w-full bg-brand-bg/60 border border-brand-border rounded-xl px-3.5 py-2.5 text-xs text-brand-text focus:outline-none focus:border-brand-primary"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-brand-text mb-1.5">
                      City <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="City"
                      value={addressForm.city}
                      onChange={(e) => setAddressForm({ ...addressForm, city: e.target.value })}
                      className="w-full bg-brand-bg/60 border border-brand-border rounded-xl px-3.5 py-2.5 text-xs text-brand-text focus:outline-none focus:border-brand-primary"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-brand-text mb-1.5">
                      State <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="State"
                      value={addressForm.state}
                      onChange={(e) => setAddressForm({ ...addressForm, state: e.target.value })}
                      className="w-full bg-brand-bg/60 border border-brand-border rounded-xl px-3.5 py-2.5 text-xs text-brand-text focus:outline-none focus:border-brand-primary"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-brand-text mb-1.5">
                      Pincode <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={6}
                      placeholder="6-digit Pincode"
                      value={addressForm.pincode}
                      onChange={(e) => setAddressForm({ ...addressForm, pincode: e.target.value.replace(/\D/g, "") })}
                      className="w-full bg-brand-bg/60 border border-brand-border rounded-xl px-3.5 py-2.5 text-xs text-brand-text focus:outline-none focus:border-brand-primary"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-brand-text mb-2">
                    Address Label
                  </label>
                  <div className="flex gap-2">
                    {[
                      { id: "Home", label: "Home", icon: <Building2 size={13} /> },
                      { id: "Work", label: "Work", icon: <Building2 size={13} /> },
                      { id: "Other", label: "Other", icon: <Tag size={13} /> }
                    ].map(type => (
                      <button
                        key={type.id}
                        type="button"
                        onClick={() => setAddressForm({ ...addressForm, addressType: type.id })}
                        className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          addressForm.addressType === type.id
                            ? "bg-brand-primary/10 border-brand-primary text-brand-primary"
                            : "border-brand-border hover:bg-brand-secondary/40 text-brand-text-muted"
                        }`}
                      >
                        {type.icon}
                        {type.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pt-4 flex gap-3">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full bg-brand-primary hover:bg-brand-accent text-white font-bold py-3.5 px-6 rounded-2xl shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 text-xs"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Saving Address...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 size={16} />
                        Complete & Start Shopping
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* ======================================================== */}
          {/* STEP 3: COMPLETE / ALL SET                               */}
          {/* ======================================================== */}
          {currentStep === 3 && (
            <div className="py-6 flex flex-col items-center text-center">
              <div className="relative mb-5">
                <div className="absolute inset-0 rounded-full bg-green-500/20 animate-ping"></div>
                <div className="w-16 h-16 rounded-full bg-green-500 text-white flex items-center justify-center shadow-lg relative z-10">
                  <CheckCircle2 size={36} />
                </div>
              </div>

              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-green-600 dark:text-green-400 bg-green-500/10 border border-green-500/30 px-3.5 py-1 rounded-full mb-3">
                <Sparkles size={13} />
                Onboarding Complete
              </div>

              <h2 className="text-2xl font-bold text-brand-text mb-2">
                You're All Set!
              </h2>

              <p className="text-xs text-brand-text-muted max-w-sm mb-6 leading-relaxed">
                Welcome to Me Nestham By Bhanni. Your profile and delivery address are verified and ready for seamless shopping.
              </p>

              {/* Summary Card */}
              <div className="w-full max-w-md bg-brand-bg/60 border border-brand-border rounded-2xl p-4 text-xs text-left mb-6 space-y-2">
                <div className="flex items-center justify-between pb-2 border-b border-brand-border/60">
                  <span className="text-brand-text-muted">Customer Name:</span>
                  <span className="font-bold text-brand-primary">{personalForm.fullName || profile?.full_name}</span>
                </div>
                <div className="flex items-center justify-between pb-2 border-b border-brand-border/60">
                  <span className="text-brand-text-muted">Contact Phone:</span>
                  <span className="font-semibold text-brand-text">{personalForm.phone || profile?.phone}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-brand-text-muted">Delivery City:</span>
                  <span className="font-semibold text-brand-text">{addressForm.city || profile?.addresses?.[0]?.city}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleFinishOnboarding}
                className="w-full max-w-md bg-brand-primary hover:bg-brand-accent text-white font-bold py-3.5 px-6 rounded-2xl shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2 cursor-pointer text-xs"
              >
                <span>Continue to Me Nestham</span>
                <ArrowRight size={15} />
              </button>

              <p className="text-[10px] text-brand-text-muted mt-3">
                Redirecting automatically in 3 seconds...
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
