import React from "react";
import AdminSectionManager from "./AdminSectionManager";
import { Sparkles } from "lucide-react";

export default function AdminNewArrivals() {
  return (
    <AdminSectionManager
      section="new_arrivals"
      title="Manage New Arrivals"
      subtitle="Select and arrange products for the New Arrivals section on the customer-facing storefront."
      field="featured"
      icon={Sparkles}
      badgeText="New Arrival"
    />
  );
}
