import React from "react";
import AdminSectionManager from "./AdminSectionManager";
import { Star } from "lucide-react";

export default function AdminBestsellers() {
  return (
    <AdminSectionManager
      section="bestsellers"
      title="Manage Bestseller Items"
      subtitle="Select and arrange products for the Bestseller Items section on the customer-facing storefront."
      field="bestseller"
      icon={Star}
      badgeText="Bestseller"
    />
  );
}
