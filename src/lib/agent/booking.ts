/**
 * Resolves the booking(s) authorized for a conversation.
 *
 * Phone number match comes first. When a guest writes from an unrecognized
 * phone (dead battery, partner's phone, new SIM), they can authenticate via
 * `verify_booking` (booking number + full name), which binds the verified
 * reservation to this conversation's server-side `AgentState`.
 *
 * Every place that scopes reads or access releases to a conversation's booking
 * goes through here, so phone-matched and verified-alternate-phone guests obey
 * the exact same code-enforced boundaries.
 */

import {
  findReservationsByPhone,
  getReservation,
  type ReservationView,
} from "@/lib/arbio/queries";

import { getVerifiedBooking } from "./state";

export interface ResolvedConversationBookings {
  bookings: ReservationView[];
  /** True when the booking was bound via booking number + full name rather than phone match. */
  verifiedFromAlternatePhone: boolean;
}

export function resolveConversationBookings(
  conversationId: string,
  waId: string,
): ResolvedConversationBookings {
  const byPhone = findReservationsByPhone(waId);
  if (byPhone.length > 0) {
    return { bookings: byPhone, verifiedFromAlternatePhone: false };
  }

  const verified = getVerifiedBooking(conversationId);
  if (verified) {
    const reservation = getReservation(verified.reservationId);
    if (reservation) {
      return { bookings: [reservation], verifiedFromAlternatePhone: true };
    }
  }

  return { bookings: [], verifiedFromAlternatePhone: false };
}

export function resolveConversationBooking(
  conversationId: string,
  waId: string,
): ReservationView | undefined {
  return resolveConversationBookings(conversationId, waId).bookings[0];
}
