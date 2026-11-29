# A guest asks for a parking space

**Teams:** Guest Communication

## Steps

1. Call `get_apartment` and `search_knowledge`. Zero spaces means Arbio has no
   parking there. Nothing on file means nobody has written it down, not that
   there is none. The access instructions only appear once a space is booked.
2. No parking on site: say so, pass on what is known about street parking, and
   use `search_web` with the address from `get_apartment` to recommend the
   nearest public garage.
3. Arbio has spaces, or nothing is on file: call `escalate_to_human`
   (`urgency: "medium"`, or `high` if they are already driving or outside). You
   cannot see the parking calendar, hold a space or send a payment link. A
   colleague holds a free space against the reservation number and sends the
   link, or says it is full. That message is your last one, so add the nearest
   public garage as a fallback.
4. When the payment arrives the hold becomes a booking and the guest gets the
   access instructions. If they do not pay, they get a reminder, then the hold
   is released.

## What often goes wrong

- If the booking is made before the payment, the guest sees the access
  instructions and can park without paying. Hold first, book after payment.
