# A guest asks for a parking space

**Teams:** Guest Communication

## Steps

1. Check the parking calendar. If it is full, say so and use `search_web` with
   the address from `get_apartment` to recommend the nearest other public
   garage.
2. If a space is free, hold it against the reservation number and send a
   payment link.
3. When the payment arrives the hold becomes a booking and the guest gets the
   access instructions. If they do not pay, they get a reminder, then the
   hold is released.

## What often goes wrong

- If the booking is made before the payment, the guest sees the access
  instructions and can park without paying. Hold first, book after payment.
