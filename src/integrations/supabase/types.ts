export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      admin_audit: {
        Row: {
          action: string
          admin_id: string | null
          admin_label: string
          at: string
          details: NonNullable<Json>
          id: number
          reason: string | null
          target_id: string | null
          target_label: string
          target_role: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          admin_id?: string | null
          admin_label: string
          at?: string
          details?: NonNullable<Json>
          id?: never
          reason?: string | null
          target_id?: string | null
          target_label: string
          target_role?: string | null
        }
        Update: {
          action?: string
          admin_id?: string | null
          admin_label?: string
          at?: string
          details?: NonNullable<Json>
          id?: never
          reason?: string | null
          target_id?: string | null
          target_label?: string
          target_role?: string | null
        }
        Relationships: []
      }
      app_secrets: {
        Row: {
          name: string
          updated_at: string
          value: string
        }
        ComputedFields: never
        Insert: {
          name: string
          updated_at?: string
          value: string
        }
        Update: {
          name?: string
          updated_at?: string
          value?: string
        }
        Relationships: []
      }
      app_settings: {
        Row: {
          key: string
          updated_at: string
          value: number
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string
          value: number
        }
        Update: {
          key?: string
          updated_at?: string
          value?: number
        }
        Relationships: []
      }
      bookings: {
        Row: {
          booked_by: string | null
          created_at: string
          data: NonNullable<Json>
          id: string
          senior_id: string
          updated_at: string
          can_work_booking: boolean | null
        }
        ComputedFields: "can_work_booking"
        Insert: {
          booked_by?: string | null
          created_at?: string
          data: NonNullable<Json>
          id: string
          senior_id: string
          updated_at?: string
        }
        Update: {
          booked_by?: string | null
          created_at?: string
          data?: NonNullable<Json>
          id?: string
          senior_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      care_items: {
        Row: {
          data: NonNullable<Json>
          id: string
          kind: string
          senior_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          data: NonNullable<Json>
          id: string
          kind: string
          senior_id: string
          updated_at?: string
        }
        Update: {
          data?: NonNullable<Json>
          id?: string
          kind?: string
          senior_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      care_plans: {
        Row: {
          created_at: string
          ends: string
          granted_by: string | null
          id: string
          payment_id: string | null
          price: number
          senior_id: string
          starts: string
          verified: boolean
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          ends: string
          granted_by?: string | null
          id: string
          payment_id?: string | null
          price: number
          senior_id: string
          starts: string
          verified?: boolean
        }
        Update: {
          created_at?: string
          ends?: string
          granted_by?: string | null
          id?: string
          payment_id?: string | null
          price?: number
          senior_id?: string
          starts?: string
          verified?: boolean
        }
        Relationships: []
      }
      catalog: {
        Row: {
          data: NonNullable<Json>
          id: string
          kind: string
          ord: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          data: NonNullable<Json>
          id: string
          kind: string
          ord?: number
          updated_at?: string
        }
        Update: {
          data?: NonNullable<Json>
          id?: string
          kind?: string
          ord?: number
          updated_at?: string
        }
        Relationships: []
      }
      family_links: {
        Row: {
          created_at: string
          family_id: string
          senior_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          family_id: string
          senior_id: string
        }
        Update: {
          created_at?: string
          family_id?: string
          senior_id?: string
        }
        Relationships: []
      }
      live_presence: {
        Row: {
          accuracy: number | null
          lat: number | null
          lng: number | null
          located_at: string | null
          online: boolean
          user_id: string
        }
        ComputedFields: never
        Insert: {
          accuracy?: number | null
          lat?: number | null
          lng?: number | null
          located_at?: string | null
          online?: boolean
          user_id: string
        }
        Update: {
          accuracy?: number | null
          lat?: number | null
          lng?: number | null
          located_at?: string | null
          online?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "live_presence_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      medicine_prices: {
        Row: {
          id: string
          name: string
          price: number
        }
        ComputedFields: never
        Insert: {
          id: string
          name: string
          price: number
        }
        Update: {
          id?: string
          name?: string
          price?: number
        }
        Relationships: []
      }
      notices: {
        Row: {
          created_at: string
          data: NonNullable<Json>
          id: string
          senior_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          data: NonNullable<Json>
          id: string
          senior_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          data?: NonNullable<Json>
          id?: string
          senior_id?: string | null
          user_id?: string
        }
        Relationships: []
      }
      otp_codes: {
        Row: {
          attempts: number
          code_hash: string
          created_at: string
          expires_at: string
          id: string
          phone: string
          used_at: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          code_hash: string
          created_at?: string
          expires_at: string
          id: string
          phone: string
          used_at?: string | null
        }
        Update: {
          attempts?: number
          code_hash?: string
          created_at?: string
          expires_at?: string
          id?: string
          phone?: string
          used_at?: string | null
        }
        Relationships: []
      }
      otp_requests: {
        Row: {
          at: string
          id: number
          ip: string | null
          phone: string
          purpose: string
        }
        ComputedFields: never
        Insert: {
          at?: string
          id?: never
          ip?: string | null
          phone: string
          purpose?: string
        }
        Update: {
          at?: string
          id?: never
          ip?: string | null
          phone?: string
          purpose?: string
        }
        Relationships: []
      }
      partner_certificates: {
        Row: {
          doc: string
          id: string
          issuer: string
          name: string
          note: string | null
          owner_user: string
          partner_id: string
          reviewed_at: string | null
          status: string
          uploaded_at: string
        }
        ComputedFields: never
        Insert: {
          doc: string
          id: string
          issuer: string
          name: string
          note?: string | null
          owner_user: string
          partner_id: string
          reviewed_at?: string | null
          status?: string
          uploaded_at?: string
        }
        Update: {
          doc?: string
          id?: string
          issuer?: string
          name?: string
          note?: string | null
          owner_user?: string
          partner_id?: string
          reviewed_at?: string | null
          status?: string
          uploaded_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "partner_certificates_owner_user_fkey"
            columns: ["owner_user"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_payout_accounts: {
        Row: {
          partner_id: string
          partner_kind: string
          route_account: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          partner_id: string
          partner_kind: string
          route_account: string
          updated_at?: string
        }
        Update: {
          partner_id?: string
          partner_kind?: string
          route_account?: string
          updated_at?: string
        }
        Relationships: []
      }
      payment_orders: {
        Row: {
          amount: number
          created_at: string
          kind: string
          order_id: string
          partner_id: string | null
          routed: boolean
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          kind: string
          order_id: string
          partner_id?: string | null
          routed?: boolean
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          kind?: string
          order_id?: string
          partner_id?: string | null
          routed?: boolean
          user_id?: string
        }
        Relationships: []
      }
      payments: {
        Row: {
          amount: number
          base: number
          booking_id: string | null
          commission: number
          created_at: string
          delivery_fee: number
          id: string
          kind: string
          order_id: string | null
          paid_out_at: string | null
          partner_id: string | null
          partner_kind: string | null
          partner_share: number
          payout: string
          payout_before_dispute: string | null
          payout_ref: string | null
          routed: boolean
          senior_id: string | null
          user_id: string | null
          verified: boolean
        }
        ComputedFields: never
        Insert: {
          amount: number
          base?: number
          booking_id?: string | null
          commission?: number
          created_at?: string
          delivery_fee?: number
          id: string
          kind: string
          order_id?: string | null
          paid_out_at?: string | null
          partner_id?: string | null
          partner_kind?: string | null
          partner_share?: number
          payout?: string
          payout_before_dispute?: string | null
          payout_ref?: string | null
          routed?: boolean
          senior_id?: string | null
          user_id?: string | null
          verified?: boolean
        }
        Update: {
          amount?: number
          base?: number
          booking_id?: string | null
          commission?: number
          created_at?: string
          delivery_fee?: number
          id?: string
          kind?: string
          order_id?: string | null
          paid_out_at?: string | null
          partner_id?: string | null
          partner_kind?: string | null
          partner_share?: number
          payout?: string
          payout_before_dispute?: string | null
          payout_ref?: string | null
          routed?: boolean
          senior_id?: string | null
          user_id?: string | null
          verified?: boolean
        }
        Relationships: []
      }
      plan_reports: {
        Row: {
          created_at: string
          plan_id: string
          reason: string
          reporter: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          plan_id: string
          reason: string
          reporter: string
        }
        Update: {
          created_at?: string
          plan_id?: string
          reason?: string
          reporter?: string
        }
        Relationships: [
          {
            foreignKeyName: "plan_reports_reporter_fkey"
            columns: ["reporter"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          address: string | null
          age: number | null
          city: string | null
          consent_at: string | null
          created_at: string
          health: Json | null
          home_lat: number | null
          home_lng: number | null
          id: string
          name: string
          phone: string | null
          pincode: string | null
          state: string | null
          username: string | null
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          age?: number | null
          city?: string | null
          consent_at?: string | null
          created_at?: string
          health?: Json | null
          home_lat?: number | null
          home_lng?: number | null
          id: string
          name?: string
          phone?: string | null
          pincode?: string | null
          state?: string | null
          username?: string | null
        }
        Update: {
          address?: string | null
          age?: number | null
          city?: string | null
          consent_at?: string | null
          created_at?: string
          health?: Json | null
          home_lat?: number | null
          home_lng?: number | null
          id?: string
          name?: string
          phone?: string | null
          pincode?: string | null
          state?: string | null
          username?: string | null
        }
        Relationships: []
      }
      rider_private: {
        Row: {
          aadhaar_doc: string | null
          aadhaar_name: string | null
          created_at: string
          delivery_id: string
          doc_uploaded_at: string | null
          owner_partner_id: string
          owner_user: string
          phone: string
          rider_user: string | null
        }
        ComputedFields: never
        Insert: {
          aadhaar_doc?: string | null
          aadhaar_name?: string | null
          created_at?: string
          delivery_id: string
          doc_uploaded_at?: string | null
          owner_partner_id: string
          owner_user: string
          phone: string
          rider_user?: string | null
        }
        Update: {
          aadhaar_doc?: string | null
          aadhaar_name?: string | null
          created_at?: string
          delivery_id?: string
          doc_uploaded_at?: string | null
          owner_partner_id?: string
          owner_user?: string
          phone?: string
          rider_user?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "rider_private_owner_user_fkey"
            columns: ["owner_user"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rider_private_rider_user_fkey"
            columns: ["rider_user"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tracking_sessions: {
        Row: {
          accuracy: number | null
          booking_id: string
          expires_at: string
          id: string
          latitude: number | null
          located_at: string | null
          longitude: number | null
          owner_id: string
          partner_email: string
          partner_id: string | null
          service: string
          stopped: boolean
          viewer_email: string | null
        }
        ComputedFields: never
        Insert: {
          accuracy?: number | null
          booking_id: string
          expires_at?: string
          id?: string
          latitude?: number | null
          located_at?: string | null
          longitude?: number | null
          owner_id: string
          partner_email: string
          partner_id?: string | null
          service: string
          stopped?: boolean
          viewer_email?: string | null
        }
        Update: {
          accuracy?: number | null
          booking_id?: string
          expires_at?: string
          id?: string
          latitude?: number | null
          located_at?: string | null
          longitude?: number | null
          owner_id?: string
          partner_email?: string
          partner_id?: string | null
          service?: string
          stopped?: boolean
          viewer_email?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tracking_owner_profile_fk"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admin_delete_user_data: {
        Args: { _admin: string; _reason?: string; _target: string }
        Returns: Json
      }
      admin_grant_care_plan: {
        Args: { _days: number; _senior: string }
        Returns: string
      }
      admin_hide_review: {
        Args: { _booking: string; _hidden: boolean }
        Returns: undefined
      }
      admin_mark_payout: {
        Args: { _ids: string[]; _ref: string; _status: string }
        Returns: number
      }
      admin_resolve_no_show: {
        Args: { _booking: string; _refund: boolean }
        Returns: undefined
      }
      admin_set_plan_hidden: {
        Args: { _hidden: boolean; _id: string }
        Returns: undefined
      }
      admin_set_route_account: {
        Args: { _account: string; _partner: string }
        Returns: undefined
      }
      admin_set_setting: {
        Args: { _key: string; _value: number }
        Returns: undefined
      }
      app_rates: {
        Args: Record<PropertyKey, never>
        Returns: {
          key: string
          value: number
        }[]
      }
      booking_quote: { Args: { _data: Json }; Returns: Json }
      can_manage_senior: { Args: { _senior: string }; Returns: boolean }
      can_view_senior: { Args: { _senior: string }; Returns: boolean }
      can_work_booking: {
        Args: {
          _b: Omit<
            Database["public"]["Tables"]["bookings"]["Row"],
            Database["public"]["Tables"]["bookings"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      catalog_for_me: {
        Args: Record<PropertyKey, never>
        Returns: {
          data: Json
          id: string
          kind: string
          ord: number
        }[]
      }
      certificate_document: { Args: { _id: string }; Returns: string }
      choose_role: {
        Args: { _role: Database["public"]["Enums"]["app_role"] }
        Returns: undefined
      }
      claim_rider: { Args: Record<PropertyKey, never>; Returns: number }
      close_overdue_bookings: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      coach_delete_plan: { Args: { _id: string }; Returns: undefined }
      coach_save_packs: { Args: { _packs: Json }; Returns: Json }
      coach_save_plan: { Args: { _data: Json }; Returns: string }
      create_tracking: {
        Args: {
          _booking: string
          _partner: string
          _service: string
          _viewer?: string
        }
        Returns: string
      }
      dispatch_booking: { Args: { _id: string }; Returns: undefined }
      has_care_plan: { Args: { _senior: string }; Returns: boolean }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      has_role_text: { Args: { _role: string }; Returns: boolean }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_family_of: {
        Args: { _senior: string; _user: string }
        Returns: boolean
      }
      is_partner: { Args: Record<PropertyKey, never>; Returns: boolean }
      job_details: {
        Args: { _booking: string }
        Returns: {
          address: string
          city: string
          home_lat: number
          home_lng: number
          name: string
          phone: string
          pincode: string
          state: string
        }[]
      }
      km: {
        Args: { _lat1: number; _lat2: number; _lng1: number; _lng2: number }
        Returns: number
      }
      link_senior: { Args: { _phone: string }; Returns: string }
      my_coach_listing: { Args: Record<PropertyKey, never>; Returns: string }
      my_listing_ids: { Args: Record<PropertyKey, never>; Returns: string[] }
      my_rider_ids: { Args: Record<PropertyKey, never>; Returns: string[] }
      my_store: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          kind: string
          verified: boolean
        }[]
      }
      notify_senior_circle: {
        Args: { _body: string; _senior: string; _title: string; _who: Json }
        Returns: undefined
      }
      otp_take: {
        Args: { _ip: string; _phone: string; _purpose?: string }
        Returns: string
      }
      otp_try: {
        Args: { _id: string; _max?: number; _phone: string }
        Returns: Json
      }
      otp_use: { Args: { _id: string }; Returns: boolean }
      owner_of_partner: { Args: { _partner: string }; Returns: string }
      partner_assign_rider: {
        Args: { _booking: string; _rider: string }
        Returns: undefined
      }
      partner_delete_certificate: { Args: { _id: string }; Returns: undefined }
      partner_delete_dish: { Args: { _id: string }; Returns: undefined }
      partner_earnings: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          base: number
          booking_id: string
          commission: number
          created_at: string
          delivery_fee: number
          id: string
          kind: string
          paid_out_at: string
          partner_share: number
          payout: string
          payout_ref: string
        }[]
      }
      partner_remove_rider: { Args: { _id: string }; Returns: undefined }
      partner_reviews: {
        Args: { _partner: string }
        Returns: {
          at: string
          booking_id: string
          explanation: number
          hidden: boolean
          punctuality: number
          rating: number
          reviewer: string
          safety: number
          text: string
        }[]
      }
      partner_save_dish: { Args: { _data: Json }; Returns: string }
      partner_save_rider: { Args: { _data: Json }; Returns: string }
      partner_serves_senior: {
        Args: { _senior: string; _visit_only: boolean }
        Returns: boolean
      }
      partner_set_pickup: {
        Args: { _lat: number; _lng: number }
        Returns: undefined
      }
      partner_start_trip: { Args: { _booking: string }; Returns: undefined }
      partner_update_status: {
        Args: { _booking: string; _status: string }
        Returns: undefined
      }
      partner_upload_certificate: {
        Args: { _doc: string; _issuer: string; _name: string }
        Returns: string
      }
      record_care_plan: {
        Args: {
          _payment: string
          _price: number
          _senior: string
          _verified: boolean
        }
        Returns: Json
      }
      redispatch_for: { Args: { _partners: string[] }; Returns: undefined }
      refresh_certifications: { Args: { _partner: string }; Returns: undefined }
      refresh_partner_rating: {
        Args: { _partner: string; _type: string }
        Returns: undefined
      }
      report_no_show: { Args: { _booking: string }; Returns: undefined }
      report_plan: { Args: { _id: string; _reason: string }; Returns: boolean }
      review_certificate: {
        Args: { _approve: boolean; _id: string; _note: string }
        Returns: undefined
      }
      rider_document: { Args: { _delivery_id: string }; Returns: string }
      rider_feed: {
        Args: Record<PropertyKey, never>
        Returns: {
          booking_id: string
          data: Json
          kind: string
        }[]
      }
      rider_respond: {
        Args: { _accept: boolean; _booking: string }
        Returns: undefined
      }
      rider_update_status: {
        Args: { _booking: string; _status: string }
        Returns: undefined
      }
      rider_upload_aadhaar: {
        Args: { _doc: string; _name: string }
        Returns: undefined
      }
      save_senior_location: {
        Args: {
          _city: string
          _pincode: string
          _senior: string
          _state: string
        }
        Returns: undefined
      }
      save_senior_pin: {
        Args: { _lat: number; _lng: number; _senior: string }
        Returns: undefined
      }
      save_senior_profile: {
        Args: { _address: string; _health: Json; _senior: string }
        Returns: undefined
      }
      set_presence: {
        Args: {
          _accuracy: number
          _lat: number
          _lng: number
          _online: boolean
        }
        Returns: undefined
      }
      setting: { Args: { _key: string }; Returns: number }
      share_tracking: {
        Args: { _accuracy: number; _id: string; _lat: number; _lng: number }
        Returns: undefined
      }
      stop_tracking: { Args: { _id: string }; Returns: undefined }
      submit_partner: { Args: { _data: Json; _kind: string }; Returns: string }
      track_booking: {
        Args: { _booking: string }
        Returns: {
          accuracy: number
          home_lat: number
          home_lng: number
          lat: number
          lng: number
          located_at: string
          pickup_lat: number
          pickup_lng: number
          role: string
          status: string
          vehicle: string
          who: string
        }[]
      }
      trust_this_update: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      valid_review: { Args: { _r: Json; _type: string }; Returns: boolean }
      visible_people: {
        Args: Record<PropertyKey, never>
        Returns: {
          address: string
          age: number
          city: string
          consent_at: string
          email: string
          health: Json
          home_lat: number
          home_lng: number
          id: string
          linked_senior_ids: string[]
          name: string
          phone: string
          pincode: string
          role: Database["public"]["Enums"]["app_role"]
          state: string
          username: string
        }[]
      }
    }
    Enums: {
      app_role: "senior" | "family" | "admin" | "partner" | "delivery"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["senior", "family", "admin", "partner", "delivery"],
    },
  },
} as const
