/**
 * @mock Static fixture — seeded sample data for local development until the Go Chi
 * backend (server/) is wired. See data/DATA_CONTROL.md.
 *
 * Blood Donor dashboard + request-details contract: the registered-donor feed
 * (donation requests), urgency semantics, detail fields and page copy live in the
 * data layer (SDUI direction) so the dashboard and detail page stay presentational
 * and a backend feed can replace the seed without touching UI code.
 */

import type { BloodGroup } from './bloodDonor';

/** Urgency band for a request — drives badge colors + the "For:" line emphasis. */
export type BloodRequestUrgency = 'urgent' | 'high' | 'normal';

/**
 * A hospital/blood-bank donation request shown on the registered-donor dashboard
 * and its detail page. Detail fields are required (never optional) — every seed
 * request is fully specified so the detail page renders only real data.
 */
export interface BloodRequest {
  id: string;
  /** Requesting hospital or blood bank. */
  hospital: string;
  /** City part of the request location (used by the "Nearby" filter). */
  city: string;
  /** State part of the request location. */
  state: string;
  /** Blood group required. */
  bloodGroup: BloodGroup;
  /** Units required. */
  unitsRequired: number;
  /** Short patient context shown as the "For: …" line / Purpose heading. */
  patientContext: string;
  /** Patient name. Server-owned PII: blank on the public (anon) board projection. */
  patientName: string;
  /** Name of the person who receives a donor's call. Server-owned PII: blank for anon. */
  contactPerson: string;
  /** Hours elapsed since the request was posted (relative label is computed). */
  postedHoursAgo: number;
  /** Deadline chip copy (e.g. "Needed within 6 hours"). */
  neededWithin: string;
  /** Whether the hospital is verified (green chip). */
  verified: boolean;
  /** Urgency band (badge color + For-line emphasis). */
  urgency: BloodRequestUrgency;
  /** Hospital photo (Unsplash, mock-stage convention). */
  imageUrl: string;
  /** One-line purpose description under the context (e.g. ICU status). */
  purposeDescription: string;
  /** Patient age in years. */
  patientAge: number;
  /** Patient gender label. */
  patientGender: string;
  /** Hospital contact number (tel: link). */
  hospitalContact: string;
  /** Full hospital address (map search query). */
  hospitalAddress: string;
  /** Coordinating-remarks note for the donor. */
  remarks: string;
  /** Distance from the donor's registered location (mock geo until backend). */
  distanceKm: number;
}

/**
 * Seed donation requests (dashboard feed + detail pages) — replaced by the
 * backend feed later. Realigned to the reference dashboard/detail designs.
 */
export const BLOOD_REQUESTS: BloodRequest[] = [
  {
    id: 'br-1',
    hospital: 'Government General Hospital',
    city: 'Chennai',
    state: 'Tamil Nadu',
    bloodGroup: 'O+',
    unitsRequired: 3,
    patientContext: 'Accident Patient (Emergency)',
    patientName: 'R. Kumar',
    contactPerson: 'S. Kumar',
    postedHoursAgo: 2,
    neededWithin: 'Needed within 24 hours',
    verified: true,
    urgency: 'urgent',
    imageUrl:
      'https://images.unsplash.com/photo-1586773867764-31fc3e2c1e1f?fm=jpg&fit=crop&q=80&w=400&h=400',
    purposeDescription: 'Patient is in the ICU and requires an immediate transfusion.',
    patientAge: 32,
    patientGender: 'Male',
    hospitalContact: '+91 98765 43210',
    hospitalAddress: 'Park Town, Chennai, Tamil Nadu',
    remarks: 'Donor should carry a valid ID proof at the time of donation.',
    distanceKm: 4.2,
  },
  {
    id: 'br-2',
    hospital: 'Apollo Hospitals',
    city: 'Chennai',
    state: 'Tamil Nadu',
    bloodGroup: 'A-',
    unitsRequired: 2,
    patientContext: 'Thalassemia patient — regular transfusion',
    patientName: 'A. Banu',
    contactPerson: 'M. Banu',
    postedHoursAgo: 5,
    neededWithin: 'Needed within 48 hours',
    verified: true,
    urgency: 'high',
    imageUrl:
      'https://images.unsplash.com/photo-1519494026892-80bbd2d6a0d4?fm=jpg&fit=crop&q=80&w=400&h=400',
    purposeDescription: 'Scheduled transfusion cycle; donor compatibility already confirmed.',
    patientAge: 27,
    patientGender: 'Female',
    hospitalContact: '+91 98450 11223',
    hospitalAddress: 'Greams Road, Chennai, Tamil Nadu',
    remarks: 'Prefer donors who have donated at Apollo before.',
    distanceKm: 6.8,
  },
  {
    id: 'br-3',
    hospital: 'MIOT International',
    city: 'Chennai',
    state: 'Tamil Nadu',
    bloodGroup: 'B+',
    unitsRequired: 1,
    patientContext: 'Cancer patient — platelet transfusion',
    patientName: 'V. Ravi',
    contactPerson: 'L. Ravi',
    postedHoursAgo: 8,
    neededWithin: 'Flexible date',
    verified: true,
    urgency: 'normal',
    imageUrl:
      'https://images.unsplash.com/photo-1538108149393-fbbd81895907?fm=jpg&fit=crop&q=80&w=400&h=400',
    purposeDescription: 'Oncology day-care unit; platelets needed for the ongoing cycle.',
    patientAge: 45,
    patientGender: 'Male',
    hospitalContact: '+91 97110 44556',
    hospitalAddress: 'Manapakkam, Chennai, Tamil Nadu',
    remarks: 'Platelet donors should be non-smokers.',
    distanceKm: 9.5,
  },
  {
    id: 'br-4',
    hospital: 'Global Hospitals',
    city: 'Chennai',
    state: 'Tamil Nadu',
    bloodGroup: 'AB+',
    unitsRequired: 4,
    patientContext: 'Emergency surgery patient',
    patientName: 'K. Prakash',
    contactPerson: 'D. Prakash',
    postedHoursAgo: 1,
    neededWithin: 'Needed within 6 hours',
    verified: true,
    urgency: 'urgent',
    imageUrl:
      'https://images.unsplash.com/photo-1587351021759-3e566e65f0c7?fm=jpg&fit=crop&q=80&w=400&h=400',
    purposeDescription: 'Cardiac surgery in progress; standby units required immediately.',
    patientAge: 58,
    patientGender: 'Male',
    hospitalContact: '+91 99410 88776',
    hospitalAddress: 'Perumbakkam, Chennai, Tamil Nadu',
    remarks: 'Hospital can arrange pickup for the donor if needed.',
    distanceKm: 12.3,
  },
  {
    id: 'br-5',
    hospital: 'Kauvery Hospital',
    city: 'Chennai',
    state: 'Tamil Nadu',
    bloodGroup: 'O-',
    unitsRequired: 1,
    patientContext: 'Postpartum complication patient',
    patientName: 'S. Meena',
    contactPerson: 'R. Meena',
    postedHoursAgo: 24,
    neededWithin: 'Needed within 72 hours',
    verified: true,
    urgency: 'normal',
    imageUrl:
      'https://images.unsplash.com/photo-1584467775842-be905dbd21a9?fm=jpg&fit=crop&q=80&w=400&h=400',
    purposeDescription: 'Obstetrics unit; O- units are critically low in stock.',
    patientAge: 30,
    patientGender: 'Female',
    hospitalContact: '+91 90030 22110',
    hospitalAddress: 'Alwarpet, Chennai, Tamil Nadu',
    remarks: 'Universal donor type — most impactful donation.',
    distanceKm: 7.4,
  },
];

/** Copy for the request-details page (save banner + confirm note). */
export const BLOOD_REQUEST_DETAIL_COPY = {
  bannerTitle: 'Your donation can save a life.',
  bannerSubtitle: 'The hospital will contact you directly to coordinate the donation.',
  confirmNote: 'Your details will be shared with the hospital only after you confirm.',
};

/** Lifecycle of a targeted donor match (mirrors the server `match_status` enum). */
export type DonorMatchStatus = 'pending' | 'accepted' | 'declined' | 'completed';

/** A targeted request from one app user to one matching donor. */
export interface DonorMatchRequest {
  id: string;
  requesterUserId: string;
  requesterName: string;
  donorId: string;
  donorUserId: string;
  donorName: string;
  bloodGroup: BloodGroup;
  city: string;
  requestedAt: string;
  status: DonorMatchStatus;
}

/** Copy for the two-stage donor search flow. */
export const ASK_BLOOD_COPY = {
  fabLabel: 'Ask Blood',
  sheetTitle: 'Ask for Blood',
  requestSubtitle:
    'Post what the patient needs. Every signed-in customer in that district is notified and can open your request to call you.',
  postLabel: 'Post request',
};
