# A guest asks for a parking space

**Teams:** Guest Communication

## Steps

1. Call `get_apartment`, `get_building`, and `search_knowledge` to check
   whether this property has Arbio parking and whether the guest's booking
   already includes a space. (If it is already booked, `get_apartment` shows
   the access instructions; never invent or share unapproved codes.)
2. If the property has no Arbio parking — or if the team confirms the parking
   calendar is full — say so and use `search_web` with the address from
   `get_apartment` to recommend the nearest public garage.
3. You cannot check the live parking calendar, place a hold, or send a payment
   link yourself. If the property has Arbio parking and the guest wants to
   book a space, call `escalate_to_human` so a colleague can check the parking
   calendar, hold a free space against the reservation number, and send a
   payment link.
4. Access instructions are sent only after payment arrives (if the guest does
   not pay, the team sends a reminder and releases the hold).

## What often goes wrong

- If a booking is made before payment, the guest sees the access instructions
  and can park without paying. Hold first, book and release instructions only
  after payment.
