import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  seedBookings, seedCoaches, seedDelivery, seedDishes, seedKitchens, seedMedicines, seedNotices, seedPharmacies, seedTherapists, seedUsers,
  type Booking, type DeliveryPartner, type PartnerKind, type Coach, type DietTag, type Dish, type HealthProfile, type Kitchen, type Notice, type Pharmacy, type Role, type Status, type User, type ProfileDetails, type PartnerType, type Therapist,
} from "./seed";
import { supabase } from "@/integrations/supabase/client";
import { bookingKey, canAccessBooking, canManageSenior, canTransition, DUPLICATE_WINDOW_MS, validCity, VISIT_LEAD_MS } from "./booking-rules";
import { cloudMessage, loadCloud, planWrites, runOp, watchCloud, type Op, type Shared } from './cloud';
import { phoneCodeSignIn } from './cloud.functions';
import { toast } from 'sonner';
import { servesPincode, type Address } from './pincode';
import { MAX_PLANS_PER_COACH, planProblem } from './exercise';
import { isDetailed, reviewProblem, type ReviewInput } from './reviews';
import { MAX_PACKS, packProblem, renewalsDue, subscriptionCoach, type Pack } from './packs';
import { DEFAULT_SETTINGS, activeCarePlan, carePlanReminderDue, type CarePlan, type Settings } from './revenue';
import { needsDoctorApproval } from './therapy';
import { linkSeniorWithCode } from './family.functions';
import { activePlan, missedTwoDays } from './progress';
import { PARTNER_KEY, applicationProblem, dishProblem, findMyListing, listingFields, type Listing, type PartnerApplication } from './partners';
import { EXERCISE_SUBSCRIPTION, arrivalWindow, assignDelivery, bookingsStartingSoon, dueReminders, freshCare, hasActiveSubscription, localDate, safeVideoUrl, validNutrition, validReminder, type CareData, type ExercisePlan, type Nutrition, type Reminder } from './care';

export interface DB {
  users: User[]; coaches: Coach[]; kitchens: Kitchen[]; dishes: Dish[]; pharmacies: Pharmacy[]; therapists: Therapist[];
  bookings: Booking[]; notices: Notice[]; currentUserId: string | null; activeSeniorId: string | null;
  care: CareData;
  delivery: DeliveryPartner[];
  /** WellNest Care Plans (read-only here; created by the server after payment). */
  carePlans: CarePlan[];
  /** Commission, delivery fees and Care Plan price from Cloud. */
  settings: Settings;
  /** Last local change (ms). */
  updatedAt: number;
}
const KEY = "wellnest-db-v1";

/** Set just before leaving for Google sign-in; read once when the app loads again. */
export const RETURNING_FROM_SIGN_IN = "wellnest-signin-return";
// Captured when the app first loads, before Supabase tidies the address bar.
const loadedFromAuthLink = typeof window !== "undefined" &&
  (/(access_token|refresh_token|token_hash)=/.test(window.location.hash) || /[?&](code|token_hash)=/.test(window.location.search));
let returnChecked = false;
// Set when a code is checked on this page (not kept across reloads), so the details form can follow it.
let signedInHere = false;
/** Call right before verifying a sign-in code on the page. */
export const markSignInStarted = () => { signedInHere = true; };
/** Tests only: forget the markers, as after a page reload. */
export const resetSignInMarkers = () => { signedInHere = false; returnChecked = false; };
/** True once, on the first page load after Google sign-in or an email sign-in link. */
function cameBackFromSignIn(): boolean {
  if (returnChecked) return false;
  returnChecked = true;
  let marked = false;
  try { const at = Number(sessionStorage.getItem(RETURNING_FROM_SIGN_IN)); marked = !!at && Date.now() - at < 10 * 60_000; sessionStorage.removeItem(RETURNING_FROM_SIGN_IN); } catch { /* storage blocked */ }
  return marked || loadedFromAuthLink;
}
const fresh = (): DB => ({
  users: seedUsers, coaches: seedCoaches, kitchens: seedKitchens, dishes: seedDishes, pharmacies: seedPharmacies, therapists: seedTherapists,
  bookings: seedBookings, notices: seedNotices, currentUserId: null, activeSeniorId: null,
  care: freshCare(), delivery: seedDelivery, carePlans: [], settings: DEFAULT_SETTINGS, updatedAt: 0,
});
const uid = (p: string) => `${p}-${Math.random().toString(36).slice(2, 9)}`;

interface Ctx {
  ready: boolean; db: DB; me: User | null; senior: User | null; medicines: typeof seedMedicines;
  login: (phone: string) => User | null;
  register: (phone: string, name: string, role: Role, extra?: Partial<ProfileDetails>) => User;
  updateProfile: (p: ProfileDetails) => string | null;
  logout: () => void;
  /** Permanently removes the signed-in account after the approval code was checked. */
  deleteAccount: () => string | null;
  /** Records consent and health from the registration flow for a new senior. */
  completeOnboarding: (h: HealthProfile, address: Address) => void;
  giveConsent: () => void;
  saveHealth: (h: HealthProfile, address?: Address) => void;
  deleteHealthData: () => void;
  /** Cloud: needs the code texted to the senior's phone (sendLinkCode). */
  linkSenior: (phone: string, code?: string, ref?: string) => Promise<string | null>;
  setActiveSenior: (id: string) => void;
  unlinkFamily: (id: string) => void;
  createBooking: (b: Omit<Booking, "id" | "createdAt" | "status" | "seniorId" | "bookedBy" | "upiRef"> & { upiRef?: string }) => Booking;
  setStatus: (id: string, s: Status) => void;
  review: (id: string, r: ReviewInput) => string | null;
  markRead: () => void;
  toggleVerify: (kind: "coaches" | "kitchens" | "pharmacies" | "delivery" | "therapists", id: string) => void;
  /** Admin: set or clear a partner photo (small image data URL). */
  setPartnerPhoto: (kind: PartnerKind, id: string, photo: string | undefined) => string | null;
  /** Signed in to Lovable Cloud: data is loaded from and saved to Cloud tables (row-level security). */
  cloud: boolean;
  /** Mobile sign-in: checks the demo code on the server and starts a Cloud session. */
  phoneSignIn: (phone: string, code: string, ref?: string) => Promise<string | null>;
  toggleDishTag: (dishId: string, tag: DietTag) => void;
  resetDemo: () => void;
  saveExercisePlan: (plan: ExercisePlan) => string | null;
  subscribeExercise: (planId: string) => string | null;
  cancelSubscription: (id: string) => void;
  completeExercise: (planId: string, day: string) => void;
  requestCare: (kind: 'therapy' | 'meal', detail: string, partnerId?: string) => string | null;
  decideCare: (id: string, approved: boolean, professional: string, decision: string) => string | null;
  saveDishNutrition: (id: string, nutrition: Nutrition) => string | null;
  addReminder: (r: Pick<Reminder, 'kind' | 'label' | 'time' | 'days'>) => string | null;
  toggleReminder: (id: string) => void;
  deleteReminder: (id: string) => void;
  /** Fires due reminders and one-hour booking heads-ups for the managed senior; returns the titles fired. */
  runTimers: (now?: Date) => string[];
  /** Signed in with a real emailed code but has not finished registering yet. */
  pendingCloud: { id: string; email: string; name?: string } | null;
  completeCloudRegistration: (p: { name: string; username: string; role: Role; age?: number; city?: string }) => Promise<string | null>;
  /** Partner accounts: their own listing (pending, approved or rejected), if submitted. */
  myListing: { kind: PartnerType; listing: Listing } | null;
  /** Partner: submit or update the listing. It always goes back to "pending" until an admin approves it. */
  submitPartner: (kind: PartnerType, a: PartnerApplication) => Promise<string | null>;
  /** Approved kitchen partner: add or edit a dish (health tags stay admin-managed). */
  savePartnerDish: (d: Pick<Dish, "name" | "price" | "diet" | "jain" | "desc"> & { id?: string }) => Promise<string | null>;
  deletePartnerDish: (id: string) => Promise<string | null>;
  /** Admin: approve or reject a partner application. */
  reviewPartner: (kind: PartnerType, id: string, approve: boolean, note?: string) => string | null;
  /** Admin: approve or reject a delivery partner after checking their masked Aadhaar. */
  reviewRider: (id: string, approve: boolean, note?: string) => string | null;
  /** Reload everything from Cloud (after a server action such as accepting an order). */
  refresh: () => Promise<void>;
  /** Approved coach: publish or update one of their weekly plans (goes live straight away). */
  saveCoachPlan: (plan: ExercisePlan) => Promise<string | null>;
  deleteCoachPlan: (id: string) => Promise<string | null>;
  /** Senior or family: report a plan as unsafe or wrong. Two reports hide it until an admin reviews. */
  reportPlan: (id: string, reason: string) => Promise<string | null>;
  /** Admin: hide or restore a plan (restoring clears its reports). */
  setPlanHidden: (id: string, hidden: boolean) => Promise<string | null>;
  /** Approved coach: set their monthly packs (up to 5). */
  saveCoachPacks: (packs: Pack[]) => Promise<string | null>;
  /** Senior or family: record a paid pack. In Cloud the server checks the payment before adding credits. */
  buyPack: (coachId: string, packId: string, paymentRef: string, proof?: { orderId: string; signature: string }) => Promise<void>;
}
const C = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<DB>(fresh);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const restore = (raw: string) => {
      const saved = JSON.parse(raw) as DB;
      if (!Array.isArray(saved.users) || !Array.isArray(saved.bookings) || !Array.isArray(saved.notices) || !Array.isArray(saved.coaches) || !Array.isArray(saved.kitchens) || !Array.isArray(saved.dishes) || !Array.isArray(saved.pharmacies)) return;
      // Sign-ins are Lovable Cloud sessions now, so a sign-in saved in this browser is not restored.
      setDb({ ...fresh(), ...saved, care: { ...freshCare(), ...saved.care }, currentUserId: null, activeSeniorId: null });
    };
    try { const raw = localStorage.getItem(KEY); if (raw) restore(raw); } catch { /* use fresh demo */ }
    setReady(true);
    const onStorage = (e: StorageEvent) => { if (e.key === KEY && e.newValue) { try { restore(e.newValue); } catch { /* ignore invalid data */ } } };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const [pendingCloud, setPendingCloud] = useState<{ id: string; email: string; name?: string } | null>(null);
  // ---- Lovable Cloud mode ----
  const [cloudUserId, setCloudUserId] = useState<string | null>(null);
  const synced = useRef<DB | null>(null); // last state known to match Cloud
  const queue = useRef<Op[][]>([]);
  const busy = useRef(false);
  const reloadAgain = useRef(false);

  const applyShared = useCallback((id: string, shared: Shared) => {
    setDb((d) => {
      const meU = shared.users.find((u) => u.id === id);
      const linked = meU?.linkedSeniorIds ?? [];
      const next: DB = { ...d, ...shared, currentUserId: id, activeSeniorId: d.activeSeniorId && linked.includes(d.activeSeniorId) ? d.activeSeniorId : linked[0] ?? null };
      synced.current = next;
      return next;
    });
  }, []);
  const reload = useCallback(async () => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) return;
    if (busy.current) { reloadAgain.current = true; return; }
    try { applyShared(data.user.id, await loadCloud(supabase)); } catch (e) { toast.error(`Could not load your data: ${cloudMessage(e)}`); }
  }, [applyShared]);
  const drain = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    let failed = false;
    while (queue.current.length) {
      const ops = queue.current.shift()!;
      for (const op of ops) {
        try { await runOp(supabase, op); } catch (e) { failed = true; toast.error(cloudMessage(e)); break; }
      }
    }
    busy.current = false;
    if (failed || reloadAgain.current) { reloadAgain.current = false; void reload(); }
  }, [reload]);

  // An unfinished sign-up (code checked, details not saved) only continues on the same page. Reloading or coming
  // back later starts again from the sign-in page — except straight after returning from Google or an email link.
  const adoptCloudUser = useCallback(async (id: string, email: string, name?: string, resume = true) => {
    const [{ data: prof }, { data: roles }] = await Promise.all([
      supabase.from("profiles").select("id,username").eq("id", id).maybeSingle(),
      supabase.from("user_roles").select("role").eq("user_id", id),
    ]);
    const role = roles?.find((r) => r.role === "admin")?.role ?? roles?.[0]?.role;
    if (!role || !prof?.username) {
      if (!resume) { setPendingCloud(null); await supabase.auth.signOut(); return; }
      setPendingCloud({ id, email, name }); return;
    }
    setPendingCloud(null);
    try {
      const shared = await loadCloud(supabase);
      setCloudUserId(id);
      applyShared(id, shared);
    } catch (e) { toast.error(`Could not load your data: ${cloudMessage(e)}`); }
  }, [applyShared]);
  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        setPendingCloud(null);
        // Leaving Cloud mode: drop everything loaded from Cloud so nothing stays in memory on this device.
        if (synced.current) { synced.current = null; queue.current = []; setCloudUserId(null); setDb(fresh()); }
        return;
      }
      if (session?.user && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        const u = session.user;
        // Google accounts bring their name; it pre-fills the registration form.
        const name = typeof u.user_metadata?.["full_name"] === "string" ? u.user_metadata["full_name"] : typeof u.user_metadata?.["name"] === "string" ? u.user_metadata["name"] : undefined;
        // An unfinished sign-up continues only if the code was checked on this page, or right after Google / an email link.
        // (Supabase can also report SIGNED_IN when a saved session is restored, so the event alone isn't enough.)
        const resume = signedInHere || cameBackFromSignIn();
        setTimeout(() => { void adoptCloudUser(u.id, u.email ?? "", name, resume); }, 0);
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [adoptCloudUser]);
  // Save: Cloud when signed in to Cloud (data never kept in browser storage), otherwise this browser's demo store.
  useEffect(() => {
    if (!ready) return;
    if (cloudUserId) {
      const prev = synced.current;
      if (!prev || prev === db) return;
      synced.current = db;
      const ops = planWrites(prev, db, cloudUserId);
      if (ops.length) { queue.current.push(ops); void drain(); }
      return;
    }
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage unavailable */ }
  }, [db, ready, cloudUserId, drain]);
  // Live updates from other phones and the admin.
  useEffect(() => {
    if (!cloudUserId) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const stop = watchCloud(supabase, () => { clearTimeout(t); t = setTimeout(() => { void reload(); }, 500); });
    return () => { clearTimeout(t); stop(); };
  }, [cloudUserId, reload]);

  const me = db.users.find((u) => u.id === db.currentUserId) ?? null;
  const senior = me?.role === "senior" ? me
    : me?.role === "family" ? db.users.find((u) => u.id === (me.linkedSeniorIds.includes(db.activeSeniorId ?? "") ? db.activeSeniorId : me.linkedSeniorIds[0]) && u.role === "senior") ?? null
    : null;

  const update = useCallback((fn: (d: DB) => DB) => setDb((d) => fn(d)), []);
  // Bookings placed in the last few seconds, so a double tap (or a flood of taps) can't create the same one twice
  // before the screen has re-rendered.
  const recentBookings = useRef(new Map<string, number>());
  const myListing = me?.role === "partner" ? findMyListing(db, me.id) : null;
  const patchMe = (fn: (u: User) => User) =>
    update((d) => ({ ...d, users: d.users.map((u) => (u.id === d.currentUserId ? fn(u) : u)) }));

  const notifyAll = (d: DB, seniorId: string, title: string, body: string, who?: Notice["who"]): Notice[] => {
    const targets = [seniorId, ...d.users.filter((u) => u.linkedSeniorIds.includes(seniorId)).map((u) => u.id)];
    const at = new Date().toISOString();
    return [...targets.map((userId) => ({ id: uid("n"), userId, seniorId, title, body, at, read: false, ...(who ? { who } : {}) })), ...d.notices];
  };

  const value: Ctx = useMemo(() => ({
    ready, db, me, senior, medicines: seedMedicines, pendingCloud, cloud: !!cloudUserId,
    phoneSignIn: async (phone, code, ref) => {
      try {
        const { tokenHash } = await phoneCodeSignIn({ data: { phone, code, ref } });
        markSignInStarted();
        const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
        return error ? "Could not sign you in. Please try again." : null;
      } catch (e) { return cloudMessage(e); }
    },
    saveExercisePlan: (plan) => {
      if (me?.role !== 'admin') return 'Only administrators can manage plans.';
      if (!plan.name.trim() || !db.coaches.some(c => c.id === plan.coachId && c.verified) || plan.days.length !== 7 || new Set(plan.days.map(d => d.day)).size !== 7 || plan.days.some(d => !d.title.trim() || !Number.isFinite(d.minutes) || d.minutes < 0 || d.minutes > 60 || (d.videoUrl && !safeVideoUrl(d.videoUrl)))) return 'Enter seven days, durations of 0–60 minutes, and HTTPS video links.';
      update(d => ({ ...d, care: { ...d.care, plans: d.care.plans.some(p => p.id === plan.id) ? d.care.plans.map(p => p.id === plan.id ? plan : p) : [...d.care.plans, plan] } }));
      return null;
    },
    subscribeExercise: (planId) => {
      if (!senior?.consent?.given || !senior.health || !canManageSenior(me, senior)) return 'Complete consent and link a senior first.';
      const plan = db.care.plans.find(p => p.id === planId);
      if (!plan || !db.coaches.some(c => c.id === plan.coachId && c.verified)) return 'This plan is not available.';
      if (db.care.subscriptions.some(s => s.seniorId === senior.id && hasActiveSubscription(s))) return 'An exercise subscription is already active.';
      const starts = new Date(); const ends = new Date(starts.getTime() + EXERCISE_SUBSCRIPTION.days * 86400000);
      update(d => ({ ...d, care: { ...d.care, subscriptions: [...d.care.subscriptions, { id: uid('sub'), seniorId: senior.id, planId, starts: starts.toISOString(), ends: ends.toISOString(), remaining: EXERCISE_SUBSCRIPTION.sessions, cancelled: false }] }, notices: notifyAll(d, senior.id, 'Exercise subscription activated', `₹${EXERCISE_SUBSCRIPTION.price} paid via Razorpay · ${EXERCISE_SUBSCRIPTION.sessions} sessions · expires ${ends.toLocaleDateString('en-IN')} · no automatic renewal`) }));
      return null;
    },
    cancelSubscription: (id) => {
      if (!senior || !canManageSenior(me, senior)) return;
      update(d => ({ ...d, care: { ...d.care, subscriptions: d.care.subscriptions.map(s => s.id === id && s.seniorId === senior.id ? { ...s, cancelled: true } : s) }, notices: notifyAll(d, senior.id, 'Exercise subscription cancelled', 'Unused credits removed. Existing bookings stay. No automatic renewal or real charges.') }));
    },
    completeExercise: (planId, day) => {
      if (!senior?.consent?.given || !canManageSenior(me, senior) || !db.care.plans.some(p => p.id === planId && p.days.some(d => d.day === day))) return;
      const date = localDate(new Date());
      update(d => d.care.completions.some(c => c.seniorId === senior.id && c.planId === planId && c.day === day && c.date === date) ? d : ({ ...d, care: { ...d.care, completions: [...d.care.completions, { seniorId: senior.id, planId, date, day }] }, notices: notifyAll(d, senior.id, 'Exercise completed', `${day} · ${new Date().toLocaleString('en-IN')}`) }));
    },
    requestCare: (kind, detail, partnerId) => {
      if (!senior?.consent?.given || !senior.health || !canManageSenior(me, senior)) return 'Complete consent and link a senior first.';
      if (!detail.trim() || detail.length > 2000) return 'Enter a request of up to 2,000 characters.';
      if (kind === 'meal' && !db.kitchens.some(k => k.id === partnerId && k.verified && k.customizes)) return 'Choose a verified kitchen that customizes meals.';
      update(d => ({ ...d, care: { ...d.care, requests: [{ id: uid('req'), seniorId: senior.id, kind, detail: detail.trim(), partnerId, status: 'pending' }, ...d.care.requests] }, notices: notifyAll(d, senior.id, 'Professional review requested', `${kind === 'therapy' ? 'Therapy massage' : 'Meal customization'} · ${new Date().toLocaleString('en-IN')}`) }));
      return null;
    },
    decideCare: (id, approved, professional, decision) => {
      if (me?.role !== 'admin') return 'Only administrators can record a professional decision.';
      if (!professional.trim() || !decision.trim()) return 'Enter the reviewing professional and their decision.';
      const request = db.care.requests.find(r => r.id === id && r.status === 'pending');
      if (!request) return 'This request is no longer awaiting review.';
      update(d => ({ ...d, care: { ...d.care, requests: d.care.requests.map(r => r.id === id ? { ...r, status: approved ? 'approved' : 'rejected', professional: professional.trim(), decision: decision.trim() } : r) }, notices: notifyAll(d, request.seniorId, 'Professional review recorded', `${professional}: ${decision} · demo decision, not clinical approval`) }));
      return null;
    },
    saveDishNutrition: (id, nutrition) => {
      if (me?.role !== 'admin') return 'Only administrators can manage demo menus.';
      if (!validNutrition(nutrition)) return 'Enter positive calories and non-negative carbs and protein.';
      update(d => ({ ...d, dishes: d.dishes.map(dish => dish.id === id ? { ...dish, nutrition } : dish) }));
      return null;
    },
    addReminder: (r) => {
      if (!senior?.consent?.given || !canManageSenior(me, senior)) return 'Complete consent and link a senior first.';
      if (!validReminder(r)) return 'Enter a label (up to 80 characters), a time and at least one day.';
      if (db.care.reminders.filter(x => x.seniorId === senior.id).length >= 30) return 'You can keep up to 30 reminders.';
      const reminder: Reminder = { id: uid('rem'), seniorId: senior.id, kind: r.kind, label: r.label.trim(), time: r.time, days: [...r.days].sort(), active: true, createdBy: me!.id };
      update(d => ({ ...d, care: { ...d.care, reminders: [...d.care.reminders, reminder] }, notices: notifyAll(d, senior.id, 'Reminder added', `${reminder.label} · ${reminder.time} · added by ${me!.name}`) }));
      return null;
    },
    toggleReminder: (id) => {
      if (!senior || !canManageSenior(me, senior)) return;
      update(d => ({ ...d, care: { ...d.care, reminders: d.care.reminders.map(r => r.id === id && r.seniorId === senior.id ? { ...r, active: !r.active } : r) } }));
    },
    deleteReminder: (id) => {
      if (!senior || !canManageSenior(me, senior)) return;
      update(d => ({ ...d, care: { ...d.care, reminders: d.care.reminders.filter(r => !(r.id === id && r.seniorId === senior.id)) } }));
    },
    runTimers: (now = new Date()) => {
      if (!senior?.consent?.given || !canManageSenior(me, senior)) return [];
      const due = dueReminders(db.care.reminders.filter(r => r.seniorId === senior.id), now);
      const soon = bookingsStartingSoon(db.bookings.filter(b => b.seniorId === senior.id), db.care.bookingAlerts, now);
      const renew = renewalsDue(db.care.subscriptions.filter(s => s.seniorId === senior.id), db.care.bookingAlerts, now);
      const missedOf = (d: DB) => { const mine = d.care.completions.filter(c => c.seniorId === senior.id); return missedTwoDays(senior.id, activePlan(d.care.plans, mine), mine, d.care.bookingAlerts, now); };
      const missed = missedOf(db);
      const planDue = carePlanReminderDue(db.carePlans, senior.id, db.care.bookingAlerts, now);
      if (!due.length && !soon.length && !renew.length && !missed && !planDue) return [];
      const titles = [...due.map(r => `Reminder: ${r.label}`), ...soon.map(b => `Starting soon: ${b.title}`), ...renew.map(s => `Pack ending soon: ${s.title ?? 'Exercise pack'}`), ...(missed ? [`${senior.name} missed 2 exercise days`] : []), ...(planDue ? ["Care Plan ending soon"] : [])];
      const today = localDate(now);
      update(d => {
        // Recompute from the latest state so overlapping timer ticks never fire twice.
        const dueNow = dueReminders(d.care.reminders.filter(r => r.seniorId === senior.id), now);
        const soonNow = bookingsStartingSoon(d.bookings.filter(b => b.seniorId === senior.id), d.care.bookingAlerts, now);
        const renewNow = renewalsDue(d.care.subscriptions.filter(s => s.seniorId === senior.id), d.care.bookingAlerts, now);
        const missedNow = missedOf(d);
        const planNow = carePlanReminderDue(d.carePlans, senior.id, d.care.bookingAlerts, now);
        if (!dueNow.length && !soonNow.length && !renewNow.length && !missedNow && !planNow) return d;
        const dueIds = new Set(dueNow.map(r => r.id));
        let notices = d.notices;
        for (const r of dueNow) notices = notifyAll({ ...d, notices }, senior.id, `Reminder: ${r.label}`, `Scheduled for ${r.time} today`);
        for (const b of soonNow) notices = notifyAll({ ...d, notices }, senior.id, `Starting soon: ${b.title}`, `${b.partnerName} · ${new Date(b.when).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`);
        for (const s of renewNow) notices = notifyAll({ ...d, notices }, senior.id, `Pack ending soon: ${s.title ?? 'Exercise pack'}`, `${s.remaining} session${s.remaining === 1 ? '' : 's'} left · ends ${new Date(s.ends).toLocaleDateString('en-IN')} · renew from the coach's profile (no automatic renewal)`);
        if (planNow) notices = notifyAll({ ...d, notices }, senior.id, "Care Plan ending soon", `Bookings stay open until ${new Date(d.carePlans.find((p) => `plan:${p.id}` === planNow)!.ends).toLocaleDateString("en-IN")}. Renew from the Home page to keep booking (no automatic renewal).`);
        if (missedNow) notices = notifyAll({ ...d, notices }, senior.id, `${senior.name} missed 2 exercise days`, `No exercise was marked done on the last two plan days. A gentle call might help — or check whether the plan still suits them.`);
        return { ...d, notices, care: { ...d.care, reminders: d.care.reminders.map(r => dueIds.has(r.id) ? { ...r, lastFired: today } : r), bookingAlerts: [...d.care.bookingAlerts, ...soonNow.map(b => b.id), ...renewNow.map(s => `renew:${s.id}`), ...(missedNow ? [missedNow] : []), ...(planNow ? [planNow] : [])].slice(-200) } };
      });
      return titles;
    },
    completeCloudRegistration: async (p) => {
      if (!pendingCloud) return "Please verify your email first.";
      if (!["senior", "family", "partner", "delivery"].includes(p.role)) return "Only Senior, Family, Partner or Delivery accounts can be registered.";
      if (!validCity(p.city)) return "Please enter your city.";
      const username = p.username.trim().toLowerCase();
      const { error } = await supabase.from("profiles").update({ name: p.name.trim(), username, age: p.age ?? null, city: p.city?.trim() || null }).eq("id", pendingCloud.id);
      if (error) return error.code === "23505" ? "That username is taken. Please choose another." : "Could not save your details.";
      const { error: rErr } = await supabase.rpc("choose_role", { _role: p.role as "senior" | "family" }); // "partner" (0003) and "delivery" (0004) are newer enum values
      if (rErr && !/already set/i.test(rErr.message)) return "Could not save your role.";
      await adoptCloudUser(pendingCloud.id, pendingCloud.email);
      return null;
    },
    login: (id) => {
      const key = id.trim().toLowerCase();
      const u = db.users.find((x) => (x.phone && x.phone === key) || (x.email && x.email.toLowerCase() === key)) ?? null;
      if (u) update((d) => ({ ...d, currentUserId: u.id, activeSeniorId: u.linkedSeniorIds[0] ?? null }));
      return u;
    },
    register: (phone, name, role, extra = {}) => {
      if (!["senior", "family", "partner", "delivery"].includes(role)) throw new Error("Only Senior, Family, Partner or Delivery accounts can be registered.");
      const email = extra.email?.trim().toLowerCase() || undefined;
      const existing = db.users.find((u) => (phone && u.phone === phone) || (email && u.email?.toLowerCase() === email));
      if (existing) return existing;
      const username = extra.username?.trim().toLowerCase();
      if (username && db.users.some((u) => u.username === username)) throw new Error("That username is taken. Please choose another.");
      if (!validCity(extra.city)) throw new Error("Please enter your city.");
      const u: User = { id: uid("u"), phone, name, role, linkedSeniorIds: [], username, email, age: extra.age, city: extra.city?.trim() || undefined };
      update((d) => ({ ...d, users: [...d.users, u], currentUserId: u.id, activeSeniorId: null }));
      return u;
    },
    updateProfile: (p) => {
      if (!me) return "Please sign in again.";
      const username = p.username.trim().toLowerCase();
      const email = p.email?.trim().toLowerCase() || undefined;
      const phone = p.phone?.trim() || "";
      if (p.name.trim().length < 2) return "Please enter your full name.";
      if (!/^[a-z0-9_.]{3,20}$/.test(username)) return "Username: 3–20 letters, numbers, _ or .";
      if (email && !/^\S+@\S+\.\S+$/.test(email)) return "Please enter a valid email.";
      if (phone && !/^\d{10}$/.test(phone)) return "Mobile number must be 10 digits.";
      if (!email && !phone) return "Keep at least a mobile number or an email.";
      if (p.age !== undefined && (p.age < 18 || p.age > 120)) return "Please enter a valid age.";
      if (!validCity(p.city)) return "Please enter your city.";
      const others = db.users.filter((u) => u.id !== me.id);
      if (others.some((u) => u.username === username)) return "That username is taken.";
      if (email && others.some((u) => u.email?.toLowerCase() === email)) return "That email is used by another account.";
      if (phone && others.some((u) => u.phone === phone)) return "That mobile number is used by another account.";
      if (cloudUserId && phone !== (me.phone ?? "")) return "Verify the new mobile number with the SMS code first.";
      patchMe((u) => ({ ...u, name: p.name.trim(), username, email, phone, age: p.age, city: p.city?.trim() || undefined }));
      void supabase.auth.getUser().then(({ data }) => { if (data.user?.id === me.id) void supabase.from("profiles").update({ name: p.name.trim(), username, phone: phone || null, age: p.age ?? null, city: p.city?.trim() || null }).eq("id", me.id); });
      return null;
    },
    logout: () => { void supabase.auth.signOut(); setPendingCloud(null); update((d) => ({ ...d, currentUserId: null, activeSeniorId: null })); },
    deleteAccount: () => {
      if (!me) return "Please sign in again.";
      if (me.role === "admin" && db.users.filter((u) => u.role === "admin").length < 2) return "You are the only administrator, so this account cannot be deleted.";
      // Cloud accounts are removed on the server (rows cascade); just sign out here.
      if (cloudUserId) { void supabase.auth.signOut(); setPendingCloud(null); return null; }
      const id = me.id;
      update((d) => ({ ...d, currentUserId: null, activeSeniorId: null,
        users: d.users.filter((u) => u.id !== id).map((u) => ({ ...u, linkedSeniorIds: u.linkedSeniorIds.filter((x) => x !== id) })),
        bookings: d.bookings.filter((b) => b.seniorId !== id),
        notices: d.notices.filter((n) => n.userId !== id),
        care: { ...d.care, reminders: d.care.reminders.filter((r) => r.seniorId !== id) } }));
      void supabase.auth.signOut(); setPendingCloud(null);
      return null;
    },
    completeOnboarding: (h, a) => patchMe((u) => u.role === "senior" ? { ...u, consent: { given: true, at: new Date().toISOString() }, health: h, address: a.line.trim() || u.address, pincode: a.pincode, city: a.city.trim() || u.city, state: a.state, homeLat: a.lat, homeLng: a.lng } : u),
    giveConsent: () => patchMe((u) => u.role === "senior" ? ({ ...u, consent: { given: true, at: new Date().toISOString() } }) : u),
    saveHealth: (h, address) => {
      if (!senior?.consent?.given || !canManageSenior(me, senior)) return;
      update((d) => ({ ...d, users: d.users.map((u) => u.id === senior.id ? { ...u, health: h, ...(address ? { address: address.line, pincode: address.pincode, city: address.city, state: address.state, homeLat: address.lat, homeLng: address.lng } : {}) } : u) }));
    },
    deleteHealthData: () => {
      if (me?.role !== "senior") return;
      update((d) => ({ ...d, users: d.users.map((u) => u.id === me.id ? { ...u, health: undefined, consent: undefined } : u), bookings: d.bookings.map((b) => b.seniorId === me.id ? { ...b, prescription: undefined, prescriptionData: undefined } : b), care: { ...d.care, requests: d.care.requests.filter(r => r.seniorId !== me.id), completions: d.care.completions.filter(c => c.seniorId !== me.id), reminders: d.care.reminders.filter(r => r.seniorId !== me.id) } }));
    },
    linkSenior: async (phone, code, ref) => {
      if (me?.role !== "family") return "Only family accounts can link a senior.";
      if (cloudUserId) {
        let sid: string;
        try { sid = (await linkSeniorWithCode({ data: { phone, code: code ?? "", ref } })).seniorId; } catch (e) { return e instanceof Error ? e.message : "Couldn't link the accounts."; }
        try { applyShared(cloudUserId, await loadCloud(supabase)); } catch (e) { return cloudMessage(e); }
        setDb((d) => ({ ...d, activeSeniorId: sid }));
        return null;
      }
      const s = db.users.find((u) => u.phone === phone && u.role === "senior");
      if (!s) return "No senior account found with that number.";
      if (me?.linkedSeniorIds.includes(s.id)) return "Already linked.";
      update((d) => ({
        ...d, activeSeniorId: s.id,
        users: d.users.map((u) => (u.id === d.currentUserId ? { ...u, linkedSeniorIds: [...u.linkedSeniorIds, s.id] } : u)),
        notices: [{ id: uid("n"), userId: s.id, seniorId: s.id, title: "Family member linked", body: `${me?.name} can now see your bookings and receive alerts.`, at: new Date().toISOString(), read: false }, ...d.notices],
      }));
      return null;
    },
    setActiveSenior: (id) => { if (me?.role === "family" && me.linkedSeniorIds.includes(id)) update((d) => ({ ...d, activeSeniorId: id })); },
    unlinkFamily: (id) => {
      if (me?.role !== "senior") return;
      update((d) => ({ ...d, users: d.users.map((u) => u.id === id ? { ...u, linkedSeniorIds: u.linkedSeniorIds.filter((sid) => sid !== me.id) } : u) }));
    },
    createBooking: (b) => {
      if (!me || !senior || !canManageSenior(me, senior)) throw new Error("Link a senior before booking.");
      if (!senior.consent?.given || !senior.health) throw new Error("The senior must complete their consent and health profile first.");
      if (cloudUserId && !activeCarePlan(db.carePlans, senior.id)) throw new Error("Start the WellNest Care Plan first — it's needed for every booking.");
      const partners: { id: string; name: string; verified: boolean; servicePincodes?: string[] }[] = b.type === "fitness" ? db.coaches : b.type === "meal" ? db.kitchens : b.type === "therapy" ? db.therapists : db.pharmacies;
      if (!partners.some((p) => p.id === b.partnerId && p.verified)) throw new Error("This partner is not available.");
      const partner = partners.find((p) => p.id === b.partnerId)!;
      const homeService = !(b.type === "fitness" && b.videoUrl);
      if (homeService && !senior.pincode) throw new Error("Add the senior's pincode to their address first.");
      if (homeService && !servesPincode(partner, senior.pincode)) throw new Error(`${partner.name} does not serve pincode ${senior.pincode}.`);
      if (b.type === "therapy" && needsDoctorApproval(senior.health) && !b.doctorApproved) throw new Error("Please confirm a doctor has approved massage for this senior.");
      if (new Date(b.when) <= new Date()) throw new Error("Please select a future time.");
      if ((b.type === "fitness" || b.type === "therapy") && new Date(b.when).getTime() - Date.now() < VISIT_LEAD_MS / 2) throw new Error("Please choose a time at least an hour from now.");
      if ((b.type === "fitness" || b.type === "therapy") && db.bookings.some((existing) => existing.type === b.type && existing.partnerId === b.partnerId && existing.status !== "cancelled" && existing.when === b.when)) throw new Error("This slot has already been booked.");
      const sid = senior.id;
      const dedupe = bookingKey({ ...b, seniorId: sid });
      const seen = recentBookings.current.get(dedupe);
      if (seen && Date.now() - seen < DUPLICATE_WINDOW_MS) throw new Error("This booking is already being placed.");
      if (b.upiRef && db.bookings.some((x) => x.upiRef === b.upiRef)) throw new Error("This payment has already been used for a booking.");
      const subscription = b.subscriptionId ? db.care.subscriptions.find(s => s.id === b.subscriptionId && s.seniorId === sid && hasActiveSubscription(s) && s.remaining > 0) : undefined;
      if (b.subscriptionId && (!subscription || b.type !== 'fitness' || subscriptionCoach(subscription, db.care.plans) !== b.partnerId || new Date(b.when) >= new Date(subscription.ends))) throw new Error('No valid subscription credit for this session.');
      // Stores and kitchens with their own verified riders: the server offers the order to their nearest free rider.
      const visit = b.type === "fitness" || b.type === "therapy";
      const ownRiders = !visit && db.delivery.some((d) => d.ownerPartnerId === b.partnerId && d.verified);
      const rider = visit || ownRiders ? null : assignDelivery(db.delivery.filter((d) => !d.ownerPartnerId), db.bookings);
      if (!visit && !ownRiders && !rider) throw new Error("No verified delivery partner is available right now. Please try again later.");
      const booking: Booking = { ...b, id: uid("b"), createdAt: new Date().toISOString(), status: b.type === "medicine" ? "pending_review" : "confirmed", seniorId: sid, bookedBy: me.id, upiRef: b.upiRef ?? "UPI" + Math.floor(1e6 + Math.random() * 9e6), ...(rider ? { deliveryId: rider.id, deliveryName: rider.name } : {}) };
      const who = me.id === sid ? senior.name : `${me.name} (for ${senior.name})`;
      const time = (x: Date) => x.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
      const helper = ownRiders ? `${b.partnerName}'s delivery partner will be assigned shortly — track them under Bookings` : rider ? `Delivery by ${rider.name} (verified) around ${time(new Date(b.when))}` : b.videoUrl ? `${b.partnerName} · online video link in Bookings` : `${b.partnerName} arrives ${time(arrivalWindow(b).from)}–${time(arrivalWindow(b).to)}`;
      const whoRef: Notice["who"] = rider ? { kind: "delivery", id: rider.id, name: rider.name } : ownRiders ? { kind: b.type === "meal" ? "kitchen" : "pharmacy", id: b.partnerId, name: b.partnerName } : { kind: b.type === "therapy" ? "therapist" : "coach", id: b.partnerId, name: b.partnerName };
      recentBookings.current.set(dedupe, Date.now());
      for (const [k, at] of recentBookings.current) if (Date.now() - at > DUPLICATE_WINDOW_MS) recentBookings.current.delete(k);
      update((d) => d.bookings.some((x) => bookingKey(x) === dedupe && x.status !== "cancelled" && (!!b.upiRef || Date.now() - new Date(x.createdAt).getTime() < DUPLICATE_WINDOW_MS)) ? d : ({ ...d, care: { ...d.care, subscriptions: cloudUserId ? d.care.subscriptions /* Cloud uses the credit itself */ : d.care.subscriptions.map(s => s.id === subscription?.id ? { ...s, remaining: s.remaining - 1 } : s) }, bookings: [booking, ...d.bookings], notices: notifyAll(d, sid, `${visit ? "Session booked" : "Order received"}: ${b.title}`, `${who} · ${b.partnerName} · ${new Date(b.when).toLocaleString("en-IN")} · ${helper} · ${subscription ? 'Subscription credit used' : `₹${b.amount} paid via Razorpay`}`, whoRef) }));
      return booking;
    },
    setStatus: (id, s) => update((d) => {
      const b = d.bookings.find((x) => x.id === id);
      if (!b || !canAccessBooking(me, b) || !canTransition(b, s)) return d;
      const label = { confirmed: "Confirmed", in_progress: "Being prepared", out_for_delivery: "Out for delivery", completed: "Completed", cancelled: "Cancelled", pending_review: "Pharmacy reviewing", missed: "Not attended" }[s];
      return { ...d, care: { ...d.care, subscriptions: d.care.subscriptions.map(sub => !cloudUserId && s === 'cancelled' && b.subscriptionId === sub.id && hasActiveSubscription(sub) ? { ...sub, remaining: Math.min(sub.sessions ?? EXERCISE_SUBSCRIPTION.sessions, sub.remaining + 1) } : sub) }, bookings: d.bookings.map((x) => (x.id === id ? { ...x, status: s } : x)), notices: notifyAll(d, b.seniorId, `${b.title}: ${label}`, b.deliveryName && ["out_for_delivery", "completed"].includes(s) ? `${b.deliveryName} · delivering from ${b.partnerName}` : `Update from ${b.partnerName}`, b.deliveryId && b.deliveryName ? { kind: "delivery", id: b.deliveryId, name: b.deliveryName } : b.type === "fitness" ? { kind: "coach", id: b.partnerId, name: b.partnerName } : undefined) };
    }),
    review: (id, r) => {
      const b = db.bookings.find((x) => x.id === id);
      if (!b || b.status !== "completed" || b.review || me?.role === "admin" || !canAccessBooking(me, b)) return "You can review only your own completed bookings, once.";
      const problem = reviewProblem(b.type, r);
      if (problem) return problem;
      const rv = { rating: r.rating, text: r.text.trim(), at: new Date().toISOString(), ...(isDetailed(b.type) ? { punctuality: r.punctuality, safety: r.safety, explanation: r.explanation } : {}) };
      update((d) => ({ ...d, bookings: d.bookings.map((x) => (x.id === id ? { ...x, review: rv } : x)) }));
      return null;
    },
    markRead: () => update((d) => ({ ...d, notices: d.notices.map((n) => (n.userId === d.currentUserId ? { ...n, read: true } : n)) })),
    toggleVerify: (kind, id) => {
      if (me?.role !== "admin") return;
      const rider = kind === "delivery" ? db.delivery.find((x) => x.id === id) : undefined;
      if (rider && !rider.verified && rider.ownerPartnerId && !rider.docUploadedAt) { toast.error("They haven't uploaded their masked Aadhaar yet."); return; }
      update((d) => {
        const next = { ...d, [kind]: (d[kind] as { id: string; verified: boolean; status?: string }[]).map((x) => (x.id === id ? { ...x, verified: !x.verified, ...(x.status && !x.verified ? { status: "approved" } : {}) } : x)) } as DB;
        if (kind !== "delivery" || next.delivery.find((x) => x.id === id)?.verified) return next;
        // An unverified rider is taken off every open order; each order moves to a verified rider if one exists.
        let bookings = next.bookings;
        for (const b of bookings.filter((x) => x.deliveryId === id && !["completed", "cancelled", "missed"].includes(x.status))) {
          const rider = assignDelivery(next.delivery, bookings);
          bookings = bookings.map((x) => (x.id === b.id ? { ...x, deliveryId: rider?.id, deliveryName: rider?.name } : x));
        }
        return { ...next, bookings };
      });
    },
    setPartnerPhoto: (kind, id, photo) => {
      if (me?.role !== "admin") return "Only administrators can change partner photos.";
      if (photo !== undefined && (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo) || photo.length > 60000)) return "Use a JPG, PNG or WebP photo (it is resized automatically).";
      const key = ({ coach: "coaches", kitchen: "kitchens", pharmacy: "pharmacies", delivery: "delivery", therapist: "therapists" } as const)[kind];
      update((d) => ({ ...d, [key]: (d[key] as { id: string; photo?: string }[]).map((x) => (x.id === id ? { ...x, photo } : x)) }) as DB);
      return null;
    },
    toggleDishTag: (dishId, tag) => { if (me?.role === "admin") update((d) => ({ ...d, dishes: d.dishes.map((x) => (x.id === dishId ? { ...x, tags: x.tags.includes(tag) ? x.tags.filter((t) => t !== tag) : [...x.tags, tag] } : x)) })); },
    myListing,
    submitPartner: async (kind, a) => {
      if (me?.role !== "partner") return "Only partner accounts can apply.";
      const problem = applicationProblem(kind, a);
      if (problem) return problem;
      if (myListing && myListing.kind !== kind) return `Your account already has a ${myListing.kind} listing.`;
      const fields = listingFields(kind, a);
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("submit_partner", { _kind: kind, _data: fields });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      const key = PARTNER_KEY[kind];
      const id = myListing?.listing.id ?? uid(kind.slice(0, 2));
      const listing = { ...fields, id, ownerId: me.id, verified: false, status: "pending", appliedAt: new Date().toISOString(), ...(kind === "coach" ? { rating: 0 } : {}), ...(myListing?.listing.photo ? { photo: myListing.listing.photo } : {}),
        // Kept across resubmission, as in Cloud: verified certificates, rating summary, packs, pickup point.
        ...Object.fromEntries((["certifications", "ratingSummary", "packs", "pickupLat", "pickupLng"] as const).flatMap((k) => { const v = (myListing?.listing as unknown as Record<string, unknown> | undefined)?.[k]; return v === undefined ? [] : [[k, v]]; })) };
      update((d) => {
        const list = d[key] as Listing[];
        return { ...d, [key]: list.some((x) => x.id === id) ? list.map((x) => (x.id === id ? listing : x)) : [...list, listing] } as DB;
      });
      return null;
    },
    savePartnerDish: async (dish) => {
      if (myListing?.kind !== "kitchen" || !myListing.listing.verified) return "Only an approved kitchen can manage dishes.";
      const problem = dishProblem(dish);
      if (problem) return problem;
      const clean = { name: dish.name.trim(), price: Math.round(dish.price), diet: dish.diet, jain: !!dish.jain, desc: dish.desc.trim() };
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("partner_save_dish", { _data: { ...clean, id: dish.id } });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      const kitchenId = myListing.listing.id;
      update((d) => {
        const old = d.dishes.find((x) => x.id === dish.id && x.kitchenId === kitchenId);
        const next: Dish = { ...clean, id: old?.id ?? uid("di"), kitchenId, tags: old?.tags ?? [], ...(old?.nutrition ? { nutrition: old.nutrition } : {}) };
        return { ...d, dishes: old ? d.dishes.map((x) => (x.id === old.id ? next : x)) : [...d.dishes, next] };
      });
      return null;
    },
    deletePartnerDish: async (id) => {
      if (myListing?.kind !== "kitchen") return "Only kitchens manage dishes.";
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("partner_delete_dish", { _id: id });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      update((d) => ({ ...d, dishes: d.dishes.filter((x) => !(x.id === id && x.kitchenId === myListing.listing.id)) }));
      return null;
    },
    reviewPartner: (kind, id, approve, note) => {
      if (me?.role !== "admin") return "Only administrators can verify partners.";
      if (!approve && !note?.trim()) return "Give the partner a reason so they can fix their application.";
      const key = PARTNER_KEY[kind];
      if (!(db[key] as Listing[]).some((x) => x.id === id)) return "This application no longer exists.";
      update((d) => ({ ...d, [key]: (d[key] as Listing[]).map((x) => (x.id === id ? { ...x, verified: approve, status: approve ? "approved" : "rejected", reviewNote: note?.trim() || undefined } : x)) }) as DB);
      return null;
    },
    reviewRider: (id, approve, note) => {
      if (me?.role !== "admin") return "Only administrators can verify delivery partners.";
      const r = db.delivery.find((x) => x.id === id);
      if (!r) return "This delivery partner no longer exists.";
      if (approve && r.ownerPartnerId && !r.docUploadedAt) return "They haven't uploaded their masked Aadhaar yet.";
      if (!approve && !note?.trim()) return "Give a reason so they can fix it.";
      update((d) => ({ ...d, delivery: d.delivery.map((x) => (x.id === id ? { ...x, verified: approve, status: approve ? "approved" : "rejected", reviewNote: note?.trim() || undefined } : x)) }));
      return null;
    },
    refresh: async () => { if (cloudUserId) await reload(); },
    saveCoachPacks: async (packs) => {
      if (myListing?.kind !== "coach" || !myListing.listing.verified) return "Only an approved fitness coach can sell packs.";
      if (packs.length > MAX_PACKS) return `You can offer up to ${MAX_PACKS} packs.`;
      for (const p of packs) { const e = packProblem(p); if (e) return e; }
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("coach_save_packs", { _packs: packs.map((p) => ({ ...p, title: p.title.trim() })) });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      const id = myListing.listing.id;
      const clean = packs.map((p) => ({ ...p, id: /^pk-[a-z0-9]{6,40}$/.test(p.id) ? p.id : `pk-${Math.random().toString(36).slice(2, 12)}`, title: p.title.trim() }));
      update((d) => ({ ...d, coaches: d.coaches.map((c) => (c.id === id ? { ...c, packs: clean } : c)) }));
      return null;
    },
    buyPack: async (coachId, packId, paymentRef, proof) => {
      if (!senior || !canManageSenior(me, senior)) throw new Error("Link a senior before buying a pack.");
      const coach = db.coaches.find((c) => c.id === coachId && c.verified);
      const pack = coach?.packs?.find((p) => p.id === packId);
      if (!coach || !pack) throw new Error("This pack is no longer available.");
      // Cloud: the server already checked the payment and added the pack (confirmPayment); just refresh.
      if (cloudUserId) { void proof; await reload(); return; }
      const now = new Date();
      const sub = { id: uid("sub"), seniorId: senior.id, planId: "", coachId, packId, title: pack.title, sessions: pack.sessions, remaining: pack.sessions, price: pack.price,
        starts: now.toISOString(), ends: new Date(now.getTime() + pack.days * 86400000).toISOString(), cancelled: false, paymentRef, verified: false };
      update((d) => ({ ...d, care: { ...d.care, subscriptions: [...d.care.subscriptions, sub] }, notices: notifyAll(d, senior.id, `Pack bought: ${pack.title}`, `${pack.sessions} sessions with ${coach.name} · valid until ${new Date(sub.ends).toLocaleDateString("en-IN")} · ₹${pack.price} paid · no automatic renewal`) }));
    },
    saveCoachPlan: async (plan) => {
      if (myListing?.kind !== "coach" || !myListing.listing.verified) return "Only an approved fitness coach can publish plans.";
      const problem = planProblem(plan);
      if (problem) return problem;
      const clean: ExercisePlan = { ...plan, name: plan.name.trim(), description: plan.description?.trim() ?? "", days: plan.days.map((d) => ({ day: d.day, title: d.title.trim(), minutes: d.minutes, ...(d.videoUrl?.trim() ? { videoUrl: d.videoUrl.trim() } : {}) })) };
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("coach_save_plan", { _data: clean });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      const mine = db.care.plans.filter((p) => p.ownerId === me!.id);
      const existing = mine.find((p) => p.id === plan.id);
      if (!existing && mine.length >= MAX_PLANS_PER_COACH) return `You can publish up to ${MAX_PLANS_PER_COACH} plans. Delete one first.`;
      const saved: ExercisePlan = { ...clean, id: existing?.id ?? uid("pl"), coachId: myListing.listing.id, ownerId: me!.id, published: true, updatedAt: new Date().toISOString(),
        ...(existing?.hidden ? { hidden: true, hiddenReason: existing.hiddenReason } : { hidden: undefined, hiddenReason: undefined }) };
      update((d) => ({ ...d, care: { ...d.care, plans: existing ? d.care.plans.map((p) => (p.id === saved.id ? saved : p)) : [...d.care.plans, saved] } }));
      return null;
    },
    deleteCoachPlan: async (id) => {
      if (!me || !db.care.plans.some((p) => p.id === id && p.ownerId === me.id)) return "You can only delete your own plans.";
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("coach_delete_plan", { _id: id });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      update((d) => ({ ...d, care: { ...d.care, plans: d.care.plans.filter((p) => p.id !== id) } }));
      return null;
    },
    reportPlan: async (id, reason) => {
      if (me?.role !== "senior" && me?.role !== "family") return "Only seniors and family members can report a plan.";
      if (reason.trim().length < 3 || reason.length > 300) return "Tell us briefly what is wrong (3–300 characters).";
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("report_plan", { _id: id, _reason: reason.trim() });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      return null; // browser-only demo: reports are not stored
    },
    setPlanHidden: async (id, hidden) => {
      if (me?.role !== "admin") return "Only administrators can moderate plans.";
      if (cloudUserId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase as any).rpc("admin_set_plan_hidden", { _id: id, _hidden: hidden });
        if (error) return cloudMessage(error);
        await reload();
        return null;
      }
      update((d) => ({ ...d, care: { ...d.care, plans: d.care.plans.map((p) => (p.id === id ? (hidden ? { ...p, hidden: true, hiddenReason: "admin" as const } : { ...p, hidden: undefined, hiddenReason: undefined }) : p)) } }));
      return null;
    },
    resetDemo: () => {
      if (me?.role !== "admin") return;
      if (cloudUserId) { toast.info("Demo data lives in Lovable Cloud now and is shared by everyone, so it cannot be reset from here."); return; }
      setDb({ ...fresh(), updatedAt: Date.now() });
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [db, ready, me, senior, pendingCloud, adoptCloudUser, cloudUserId, reload, applyShared]);

  return <C.Provider value={value}>{children}</C.Provider>;
}

export function useStore() {
  const c = useContext(C);
  if (!c) throw new Error("useStore outside provider");
  return c;
}
