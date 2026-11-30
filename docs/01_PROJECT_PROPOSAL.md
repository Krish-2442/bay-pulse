# BayPulse: Project Proposal

**Dock Appointment, Yard Flow & Detention Ledger Engine (Supercharged Edition)**

| Field | Value |
|---|---|
| Document status | Approved 2026-11-30 (design decisions recorded in Section 8.7) |
| Purpose | Explain the business domain, workflows and money rules the system implements |
| Locked specification | `docs/02_SYSTEM_ARCHITECTURE.md` (exact schema, routes, keys and tokens) |
| Currency | Indian Rupees (INR) only, stored as integer **paise** (1 rupee = 100 paise) |
| Estimated reading time | 2 to 3 hours, including working through the numeric examples by hand |

### How to read this document

1. Read Section 1 to understand the business problem and the overall system.
2. Keep Section 2 (the glossary) open while you read everything else. Every later section uses its terms.
3. Read Section 3 to learn who uses the system and what each person is allowed to do.
4. Section 4 is the heart of the document. Work through every timeline and every paise calculation with a pen. If you can redo the calculations yourself, you understand the domain.
5. Sections 5, 6 and 7 explain the data model, the paid plans, and the failure scenarios we will deliberately trigger and measure.
6. Section 8 records the design options that were evaluated and the decisions that were approved.

All company names, people and numbers in the examples are fictional.

---

## 1. Real-World B2B Problem & System Overview

### 1.1 The physical setting

A **distribution center (DC)** is a large warehouse whose main job is to move goods through quickly, rather than store them for a long time. Goods arrive from suppliers on trucks, are stored for a few hours or days, and leave again on other trucks towards shops, factories or other warehouses. India's biggest warehousing clusters (Bhiwandi near Mumbai, Chakan near Pune, Hosur near Bengaluru, Farukhnagar near Gurugram) contain hundreds of such buildings.

A **dock door** is an opening in the warehouse wall, at truck-bed height, where exactly one truck parks with its rear doors facing the building so workers can move pallets between the truck and the warehouse floor. A typical DC has between 6 and 40 dock doors. The doors are the narrowest point in the whole building: the warehouse can only receive or dispatch as many trucks at a time as it has doors.

The area outside the building where trucks wait before and after using a door is called the **yard**. The entrance to the property, where a security guard or clerk records every truck that enters and leaves, is called the **gate**.

### 1.2 The businesses involved

BayPulse is a **business-to-business (B2B)** system: the people using it act on behalf of companies, not themselves. Two kinds of companies use it.

| Party | What they are | Example in this document |
|---|---|---|
| **Warehouse operator** | The company that runs the DC building, its doors and its unloading staff. Pays for BayPulse. | Sahyadri Warehousing Pvt Ltd, running the facility **Bhiwandi DC-1** |
| **Carrier** | A trucking company that owns or hires trucks and drivers and moves goods between places. Uses BayPulse for free. | Sharma Roadways, Konkan Freight Lines |
| **Dispatcher** | An office employee of a carrier who plans which truck goes where and when. Books appointments in BayPulse. | Priya at Sharma Roadways |
| **Driver** | Drives the truck. Does **not** log in to BayPulse in our scope; the dispatcher and the gate clerk act for them. | (no login) |

The goods on a truck belong to a **shipper** (the company sending them) and are delivered to a **receiver** (the company getting them). In our scope the warehouse operator acts as the receiver for inbound trucks, and we do not model shippers separately. This keeps the system focused on the relationship that creates the most friction: the warehouse operator versus the carrier.

### 1.3 A day without scheduling

Here is a realistic Monday at a 12-door DC that has no appointment system. Doors D1 to D8 are for normal goods and doors D9 to D12 are refrigerated.

| Time | What happens |
|---|---|
| 07:45 to 09:15 | 14 trucks arrive, because every dispatcher independently decided "early morning is best". Only 12 doors exist, so 2 trucks wait in the yard immediately. |
| 09:15 | Three refrigerated (frozen food) trucks are waiting, but D9 to D12 are all busy. The frozen trucks keep their engines running to power their cooling units, burning diesel. |
| 10:30 | The yard is full. New arrivals park on the public road outside the gate. |
| 11:00 | The unloading crew of 10 workers is overloaded, so each truck takes longer than normal. |
| 13:30 to 16:00 | Only 3 trucks arrive. Seven doors and most of the crew sit idle for two and a half hours. |
| 17:00 | A carrier emails a detention bill: "Truck MH-04-AB-1234 waited 4 hours 20 minutes, please pay ₹1,800." The warehouse's own handwritten gate register says the truck arrived 40 minutes after its promised time. Nobody can prove either version. |
| 18:30 | A truck booked by phone for 15:00 never arrived and nobody called. The door and two workers were kept free for it for an hour. |

### 1.4 The operational bottlenecks

1. **Arrival clustering.** Without fixed time slots, arrivals bunch together. Peak hours overflow while off-peak hours are wasted. A DC with 12 doors and a 16-hour working day has 192 door-hours of capacity per day, but when arrivals cluster it may use less than half of them productively.
2. **Wrong door type.** A refrigerated load can only go to a refrigerated door. Without planning, refrigerated trucks queue behind each other while normal doors are free.
3. **Scheduling by phone, email and spreadsheets.** Two clerks can promise the same door at the same time to two different carriers, because a spreadsheet does not stop two people from typing into the same cell. There is no single source of truth.
4. **No labour planning.** The operator cannot tell in advance how many unloading workers are needed per hour, so it either pays idle workers or overloads them.
5. **Yard congestion.** Waiting trucks block the yard and the road, which slows down every other truck and creates safety risks.

### 1.5 The billing bottlenecks

1. **Detention disputes.** When the warehouse keeps a truck waiting longer than the agreed free time, the carrier charges a per-hour **detention** fee (defined precisely in Section 2). Both sides keep their own timestamps on paper or in separate systems, so every bill becomes an argument.
2. **Unloading fees handled in cash.** Warehouses usually charge carriers a fee for unloading the truck (called a **lumper fee** in the US and **hamali** in India). This is often paid in cash at the dock, with no receipt and no audit trail, which leads to lost money and disputes.
3. **No-shows cost nothing.** A carrier that books a slot and never arrives wastes a door and a crew, but usually faces no consequence, so carriers book "just in case" slots that they never use.
4. **Late cancellations.** A carrier that cancels 30 minutes before its slot leaves the warehouse no time to give the door to someone else.
5. **Month-end reconciliation.** At the end of each month someone must work out, per carrier, how much the carrier owes for unloading and penalties, minus how much the warehouse owes for detention. Done by hand, this takes days and is often wrong.

### 1.6 How Supercharged BayPulse solves them, end to end

BayPulse turns **door time** into a resource that can be reserved, and turns every truck movement into an **immutable timestamp**, meaning a recorded time that can never be edited or deleted afterwards. Money is then calculated automatically from those timestamps.

1. **The operator configures** each facility: opening hours, slot length, door types, free time, grace period, and fee rates.
2. **The carrier's dispatcher books** an appointment in the Carrier Portal: a facility, a day, a start time, a number of slots, a load type (normal or refrigerated) and a pallet count. BayPulse reserves a matching door atomically, meaning the reservation either fully succeeds or fully fails, with no half-finished state, even when 50 dispatchers try to book the same time at once.
3. **BayPulse generates a gate pass**: a PDF document with a QR code that the driver shows at the gate.
4. **Timers start automatically.** BayPulse schedules a reminder email 2 hours before the slot, and a no-show check at the end of the grace period.
5. **At the gate**, the gate clerk scans the QR code and checks the truck in. BayPulse records the exact time and starts the free-time clock.
6. **The Live Yard Board** shows every door and every waiting truck on a screen in the operator's office, updating within about a second of any change, with no page refresh.
7. **At departure**, the gate clerk completes the appointment. BayPulse calculates the unloading fee and any detention in integer paise, records both in a **double-entry ledger** (an accounting record where every amount is written twice, once as money owed and once as where that money came from; explained fully in Section 2), and **nets** them into a single amount.
8. **The carrier pays** the net amount by UPI or card through Razorpay (in test mode, so no real money moves). BayPulse confirms the payment through a cryptographically signed message from Razorpay and issues a PDF receipt.
9. **If the truck never comes**, BayPulse marks a no-show automatically, posts the penalty, and announces the freed door time to the yard board and to carriers viewing availability.
10. **Pro-plan operators** receive automatic monthly netting statements per carrier, can push events to their own warehouse software through outbound webhooks, and get higher API rate limits.

### 1.7 The two "supercharged" additions

These two additions were chosen from the other candidate ideas because they make the money and the API provably safe.

1. **A database-enforced balance check.** PostgreSQL itself refuses to save any accounting entry whose debits and credits do not add up to the same amount. Even if our application code has a bug, the database rolls back the whole operation. Section 4.6 shows exactly how this works.
2. **Stripe-style idempotency and an atomic rate limiter.** Every booking and payment request carries an **idempotency key**, a unique identifier chosen by the client, so that retrying the same request (for example after a network timeout) can never create a second booking or a second charge. Separately, each organization's request rate is limited using a sliding time window that is enforced in a single atomic step inside Redis. Section 4.3 explains both.

### 1.8 What BayPulse deliberately does not do

Keeping the scope tight keeps the system focused and every invariant testable. The following are **out of scope**:

- Inventory tracking inside the warehouse (that is a Warehouse Management System, or WMS).
- Truck GPS tracking, route planning, or a driver mobile app.
- Real payouts of money to carriers. When the warehouse owes a carrier money, BayPulse records it as a credit that reduces the carrier's future charges.
- Tax invoices (GST). BayPulse issues statements and receipts, not tax documents.
- Currencies other than INR.
- Drop trailers (where a driver leaves a whole trailer in the yard and drives away). We model only **live unloads**, where the driver waits while the truck is unloaded.

### 1.9 System overview diagram

```mermaid
flowchart LR
    subgraph Browsers
        OC[Operator Console<br/>and Live Yard Board]
        CP[Carrier Portal]
    end
    OC -->|HTTPS REST and SSE| API[Express API pods]
    CP -->|HTTPS REST and SSE| API
    CP -->|UPI or card checkout| RZ[Razorpay Test Mode]
    RZ -->|signed webhook| API
    API --> PG[(PostgreSQL)]
    API --> RD[(Redis: cache, rate limit,<br/>idempotency, pub/sub)]
    API -->|enqueue jobs| Q[[BullMQ queues in Redis]]
    Q --> W[Worker pods]
    W --> PG
    W --> S3[(S3 bucket on Floci:<br/>gate passes, receipts, statements)]
    W --> MAIL[Mailpit locally,<br/>Resend in production]
```

How to read the diagram:

- The two user interfaces are React applications running in the browser. They talk to the **Express API**, which runs as several identical copies (called **pods** once we reach Kubernetes) so that one crashing copy does not take the system down.
- **PostgreSQL** is the system of record: if PostgreSQL says a booking exists, it exists.
- **Redis** is an in-memory data store used for short-lived data: cached availability grids, rate-limit counters, idempotency records, and messages broadcast between API pods.
- **BullMQ** is a job-queue library that stores jobs inside Redis. **Worker pods** pick up those jobs and do slow or time-delayed work: generating PDFs, sending emails, and running timers such as the no-show check.
- **Floci** is a local program that imitates Amazon S3 (Amazon's file storage service), so we can store PDFs without an AWS account during development and testing.
- **Razorpay** is the payment gateway. It sends BayPulse a signed **webhook** (an HTTP request that Razorpay makes to our server when something happens, such as a successful payment).
- **SSE (Server-Sent Events)** is a browser feature that keeps one HTTP connection open so the server can push updates to the page as they happen.

---

## 2. Complete Plain-English Domain Glossary

Every example in this section uses the same fictional facility so the numbers connect to each other.

**Reference facility: Bhiwandi DC-1** (operated by Sahyadri Warehousing, timezone `Asia/Kolkata`)

| Setting | Value | Stored as |
|---|---|---|
| Opening hours | 06:00 to 22:00, every day | `opens_at = 06:00`, `closes_at = 22:00` (local time) |
| Doors | D1 to D8 are `DRY`, D9 to D12 are `REEFER` | 12 rows in `dock_doors` |
| Slot length | 30 minutes | `slot_minutes = 30` |
| Maximum slots per booking | 4 (so at most 2 hours) | `max_slots_per_booking = 4` |
| Grace period | 30 minutes | `grace_minutes = 30` |
| Free time | 120 minutes | `free_minutes = 120` |
| Detention rate | ₹200 per completed 15-minute block (₹800 per hour) | `detention_block_paise = 20000` |
| Lumper / hamali fee | ₹40 per pallet | `lumper_pallet_paise = 4000` |
| No-show fee | ₹1,500 | `no_show_fee_paise = 150000` |
| Late-cancellation window | 4 hours before slot start | `late_cancel_window_minutes = 240` |
| Late-cancellation fee | ₹500 | `late_cancel_fee_paise = 50000` |
| Daily appointment cap | 60 appointments per day | `max_daily_appointments = 60` |

### 2.1 Dock Door (`DRY` vs `REEFER`)

- **Definition:** A single truck-sized opening in the warehouse wall where one truck is loaded or unloaded at a time. Each door has a type:
  - `DRY`: a normal door for goods that need no temperature control (cartons, packaged goods, electronics).
  - `REEFER`: a door connected to a refrigerated area, used for chilled or frozen goods. "Reefer" is the industry word for a refrigerated truck or container.
- **Why it matters:** A refrigerated load must go to a `REEFER` door, otherwise the cold chain breaks (the goods warm up and may spoil). In BayPulse the dispatcher chooses the load type when booking, and only doors of that type are offered. A load's type is therefore always the type of the door it was booked on, so we do not store it twice.
- **Example:** Bhiwandi DC-1 has 8 `DRY` doors and 4 `REEFER` doors. If all 4 `REEFER` doors are booked at 10:00, a frozen-food truck cannot be booked at 10:00, even if 6 `DRY` doors are free.

### 2.2 Slot

- **Definition:** The smallest unit of bookable door time at a facility. The day is divided into equal slots starting at opening time. A booking reserves 1 or more **consecutive** slots on one door.
- **Why it matters:** Fixed slots make the availability grid simple to compute and display, and stop bookings from leaving useless 7-minute gaps between them.
- **Example:** With `slot_minutes = 30` and hours 06:00 to 22:00, each door has 32 slots per day (16 hours × 2). A booking of 2 slots starting at 10:00 reserves door time 10:00 to 11:00. A booking cannot start at 10:10, because 10:10 is not a slot boundary.

### 2.3 Grace Period

- **Definition:** How long after the slot start time a late truck is still accepted. After the grace period ends, the appointment becomes a no-show.
- **Why it matters:** Trucks get delayed by traffic. A short grace period stops a 5-minute delay from wasting a booking, while still freeing the door if the truck is clearly not coming.
- **Example:** Slot starts at 14:00, grace is 30 minutes. A truck checking in at 14:20 is accepted (but counted as late, see On-Time %). At 14:30 the grace period ends; if the truck has not checked in by then, the appointment becomes `NO_SHOW`.

### 2.4 Turn Time

- **Definition:** The total time a truck spends on the property, from gate check-in to gate departure. This is what the carrier experiences.
- **Why it matters:** Turn time is the main operational measure of how fast a warehouse serves trucks. Carriers prefer warehouses with short turn times.
- **Example:** A truck checks in at 09:52 and departs at 12:52. Turn time = 180 minutes. Turn time is split into **yard wait** (check-in to arriving at the door: 09:52 to 10:05 = 13 minutes) and **door time** (at the door until departure: 10:05 to 12:52 = 167 minutes).

### 2.5 Dwell Time (billable)

- **Definition:** In BayPulse, **dwell time** is the part of the truck's stay that counts towards detention. It starts at the **later** of the check-in time and the slot start time, and ends at departure.
- **Why it matters:** If a truck arrives early, the warehouse did not ask it to, so the waiting before the slot starts is not the warehouse's responsibility. If a truck arrives late, the clock starts when it actually arrives.
- **Formula:** `dwell_minutes = departure_time − max(check_in_time, slot_start_time)`
- **Examples:**
  - Early truck: slot 10:00, check-in 09:52, departure 12:52. Clock starts at 10:00. Dwell = 172 minutes.
  - Late truck: slot 14:00, check-in 14:20, departure 16:05. Clock starts at 14:20. Dwell = 105 minutes.

### 2.6 Free Time

- **Definition:** The amount of dwell time the warehouse may use without paying anything. It covers normal unloading.
- **Why it matters:** Free time is the line between "normal service" and "the warehouse is holding the truck too long".
- **Example:** `free_minutes = 120`. A truck with 105 minutes of dwell owes nothing and is owed nothing for waiting. A truck with 172 minutes of dwell has used 52 minutes beyond free time.

### 2.7 Detention

- **Definition:** A fee the warehouse operator owes the carrier when the truck's dwell time exceeds free time. The truck and driver could have been earning money elsewhere, so the carrier is compensated. BayPulse bills detention in **completed 15-minute blocks**: a partly used block is not billed (Section 8 lets you change this rule).
- **Formula (all integers):**
  - `excess_minutes = max(0, dwell_minutes − free_minutes)`
  - `blocks = floor(excess_minutes / 15)` (`floor` means "round down to a whole number")
  - `detention_paise = blocks × detention_block_paise`
- **Example:** Dwell 172 minutes, free time 120 → excess 52 minutes → `floor(52 / 15) = 3` blocks (45 minutes billed, the remaining 7 minutes are not) → `3 × 20000 = 60000` paise = **₹600**.
- **Why the rate is stored per block, not per hour:** ₹755 per hour is 75,500 paise, and 75,500 ÷ 4 = 18,875 exactly, but ₹755.01 per hour is 75,501 paise, and 75,501 ÷ 4 = 18,875.25, which is not a whole number of paise. Storing the per-block amount means we only ever multiply whole numbers, so no rounding decision is ever needed.

### 2.8 Lumper / Hamali Fee

- **Definition:** The fee the warehouse operator charges the carrier for its workers unloading the truck. "Lumper" is the US industry word; "hamali" is the common Indian word for loading/unloading labour charges. BayPulse charges a fixed amount per pallet. A **pallet** is a flat wooden or plastic platform holding a stack of goods, moved by forklift; a full truck holds about 20 to 30 pallets.
- **Why it matters:** This fee is usually paid in cash at the dock with no record. Charging it through BayPulse creates a receipt and an audit trail.
- **Example:** The dispatcher declares 24 pallets when booking. At the dock the gate clerk counts 26 and corrects the number before completing. The fee uses the final count: `26 × 4000 = 104000` paise = **₹1,040**.

### 2.9 No-Show

- **Definition:** An appointment whose truck did not check in before the grace period ended. BayPulse detects this automatically with a timer and charges the no-show fee.
- **Why it matters:** The door and the unloading crew were reserved for nothing. The fee discourages "just in case" bookings, and detecting it automatically frees any remaining booked time for other trucks.
- **Example:** Konkan Freight Lines books D3 from 16:00 to 18:00 (4 slots). No truck has checked in by 16:30. At 16:30 BayPulse marks the appointment `NO_SHOW`, charges `150000` paise (₹1,500), and releases 16:30 to 18:00 so it can be booked by another truck.

### 2.10 Late Cancellation

- **Definition:** A cancellation by the carrier inside the late-cancellation window before the slot starts. Cancelling earlier is free. Cancellations by the warehouse operator are always free for the carrier.
- **Why it matters:** A cancellation 30 minutes before the slot gives the warehouse no time to fill the door. A smaller fee than the no-show fee still rewards the carrier for telling the warehouse, rather than simply not showing up.
- **Examples:** Appointment on Tuesday 15 December at 14:00; window is 240 minutes, so it opens at 10:00 that day.
  - Cancelled on Monday 14 December at 18:00 (20 hours before): free.
  - Cancelled on Tuesday at 11:30 (150 minutes before, inside the window): `50000` paise (₹500).
  - Cancelled at 14:10, during the grace period: still treated as a late cancellation (₹500, not ₹1,500), because the carrier told the warehouse.

### 2.11 Netting

- **Definition:** Combining amounts that two parties owe each other into one single amount, so that only the difference has to be paid.
- **Why it matters:** At every departure the carrier owes the lumper fee and the warehouse may owe detention. Netting means one payment instead of two transfers in opposite directions.
- **Example (carrier owes):** Lumper fee ₹1,040 owed by the carrier, detention ₹600 owed by the warehouse → net **₹440 owed by the carrier** (`104000 − 60000 = 44000` paise).
- **Example (warehouse owes):** 8 pallets → lumper fee `8 × 4000 = 32000` paise (₹320). Excess dwell 110 minutes → `floor(110 / 15) = 7` blocks → `7 × 20000 = 140000` paise (₹1,400). Net = `32000 − 140000 = −108000` paise. The carrier is owed ₹1,080. BayPulse makes no payout; the ₹1,080 stays as a **credit** that automatically reduces the carrier's next charges at this operator.

### 2.12 Door Utilization %

- **Definition:** The share of the facility's available door time that was actually used by trucks at doors.
- **Formula:** `utilization = occupied_door_minutes ÷ available_door_minutes`. For past days, occupied time is measured from `AT_DOOR` to `COMPLETED`. For future days, we show the booked percentage instead.
- **Example:** 12 doors × 16 hours × 60 = 11,520 available door-minutes. Trucks were at doors for a total of 7,488 minutes. Utilization = 7,488 ÷ 11,520 = **65.0%**.
- **Integer note:** We calculate percentages in **basis points** (hundredths of a percent) using integers only: `floor(7488 × 10000 / 11520) = 6500` basis points = 65.00%.

### 2.13 On-Time %

- **Definition:** Of all appointments that were due (trucks that checked in plus no-shows), the share whose truck checked in no later than the slot start time. Cancelled appointments are excluded, because they were never due.
- **Example:** On one day, 48 trucks checked in (41 by their slot start, 7 during the grace period) and 4 were no-shows. Due = 48 + 4 = 52. On-Time % = 41 ÷ 52 = **78.84%** (`floor(41 × 10000 / 52) = 7884` basis points; percentages are always rounded down).
- **Why it matters:** On-Time % is the carrier's reliability score. The warehouse uses it to decide which carriers to trust with the best slots (see the optional carrier scorecard idea in Section 8.6).

### 2.14 Supporting Terms

| Term | Plain-English meaning |
|---|---|
| **Facility** | One physical DC building with its own address, timezone, opening hours, doors and fee rates. One operator can run several facilities. |
| **Appointment** | A confirmed reservation of consecutive slots on one door for one truck, belonging to one carrier. |
| **Booking horizon** | How many days into the future a carrier may book. Free plan: 7 days. Pro plan: 30 days. |
| **Load reference** | The carrier's or shipper's identifier for the shipment, usually a purchase order number such as `PO-88412`. Printed on the gate pass. |
| **Paise (minor units)** | The smallest unit of the currency. All money in BayPulse is a whole number of paise, never a decimal number of rupees, so rounding errors cannot appear. ₹1,040.00 is stored as `104000`. |
| **Facility-local time** | The clock time at the facility's location. "10:00" on a gate pass means 10:00 in the facility's timezone, even if the dispatcher is in another timezone. Internally every instant is stored in UTC (Coordinated Universal Time, the global reference clock). |
| **Tenant** | One customer organization whose data is kept separate from every other customer's data. Every operator and every carrier is a tenant. |
| **Ledger** | The permanent record of every money amount BayPulse calculates. Rows are only ever added, never changed or deleted. |
| **Journal** | One group of ledger lines that together record one business event (for example "truck departed: lumper fee plus detention"). |
| **Debit / Credit** | The two sides of every journal. Each line is either a debit or a credit, and a journal's debits must add up to exactly the same total as its credits. In BayPulse, a debit to the carrier's receivable account means "the carrier owes more", and a credit means "the carrier owes less". Section 4.6 shows full examples. |
| **Receivable** | Money that someone owes you. `CARRIER_RECEIVABLE` is the amount a carrier owes a warehouse operator. When it is negative, the operator owes the carrier (a credit balance). |

---

## 3. Organizations, User Roles & RBAC Permissions Matrix

### 3.1 Organizations

An **organization** is a company account in BayPulse. Every organization has exactly one type:

| Type | Who | Pays BayPulse? | Owns |
|---|---|---|---|
| `OPERATOR` | A warehouse operator such as Sahyadri Warehousing | Yes, if on the Pro plan | Facilities, dock doors, fee settings, its ledger |
| `CARRIER` | A trucking company such as Sharma Roadways | No, carriers always use BayPulse for free | Its appointments, its balances with each operator |

The **platform admin** (the team running BayPulse itself) does not belong to any organization.

### 3.2 How people get into an organization

1. **Sign up.** A new user signs up with email and password, or with "Login with Google" or "Login with GitHub" (these use **OAuth 2.0**, a standard protocol that lets a user prove their identity through another provider without giving BayPulse their password for that provider).
2. **Automatic account linking.** If someone first signs up with email and password as `meera@sahyadri.example`, and later clicks "Login with Google" with the same email address, BayPulse links the Google login to the existing user instead of creating a duplicate, but only if Google reports that the email address is **verified** (Google has confirmed the person controls that inbox). Without that check, an attacker could create a provider account with someone else's unverified email address and take over their BayPulse account.
3. **Create or join an organization.** After the first login, the user either creates a new organization (and becomes its first admin or dispatcher) or accepts an emailed invitation link from an existing organization. Invitation links expire after 7 days.
4. **One user, one organization, one role.** To keep permissions easy to reason about, a user belongs to exactly one organization and holds exactly one role.

### 3.3 The four roles

| Role | Belongs to | Typical person | Main job in BayPulse |
|---|---|---|---|
| `OPERATOR_ADMIN` | An `OPERATOR` organization | The warehouse manager, Meera | Configures facilities, doors and fees; manages the team and the subscription; reviews the ledger |
| `GATE_CLERK` | An `OPERATOR` organization | The gate and yard clerk, Ravi | Checks trucks in, sends them to doors, completes departures, corrects pallet counts |
| `CARRIER_DISPATCHER` | A `CARRIER` organization | The dispatcher, Priya | Books, reschedules and cancels appointments; downloads gate passes; pays balances |
| `PLATFORM_ADMIN` | No organization | The BayPulse operations team | Supports tenants, suspends abusive organizations, inspects background job queues |

### 3.4 The two user interfaces

1. **Operator Console**, used by operator admins and gate clerks. Its main screen is the **Live Yard Board**: one row per dock door, a horizontal time axis for today, and one tile per appointment, coloured by status. It also contains the appointment list, facility settings, team management, ledger and balances, statements, billing and webhook settings. The platform admin uses a separate admin area inside the same application.
2. **Carrier Portal**, used by dispatchers: find a facility by its booking code, view availability, book, manage appointments, download gate passes, view balances and pay.

Both are screens of a single React application; what a user sees depends on their role.

### 3.5 RBAC permissions matrix

**RBAC (Role-Based Access Control)** means every action is allowed or refused based on the role of the person attempting it. In the table: **Yes** = allowed, **Own** = allowed only for records belonging to the user's own organization, **Read** = can view but not change, **No** = refused with HTTP `403 Forbidden`.

| Action | Surface | `OPERATOR_ADMIN` | `GATE_CLERK` | `CARRIER_DISPATCHER` | `PLATFORM_ADMIN` |
|---|---|---|---|---|---|
| Create or edit a facility (hours, slots, fees, grace, free time, daily cap) | Operator Console | Own | No | No | Read |
| Add, rename, activate or deactivate dock doors | Operator Console | Own | No | No | Read |
| Invite or remove operator team members | Operator Console | Own | No | No | No |
| View the Live Yard Board | Operator Console | Own | Own | No | Read |
| View the full door-by-door grid with carrier names | Operator Console | Own | Own | No | Read |
| Check a truck in (`CONFIRMED` to `CHECKED_IN`) | Operator Console | Own | Own | No | No |
| Send a truck to its door (`CHECKED_IN` to `AT_DOOR`) | Operator Console | Own | Own | No | No |
| Move an appointment to a different door | Operator Console | Own | Own | No | No |
| Correct the pallet count before departure | Operator Console | Own | Own | No | No |
| Complete a departure (`AT_DOOR` to `COMPLETED`, posts fees) | Operator Console | Own | Own | No | No |
| Cancel an appointment as the operator (never charges a fee) | Operator Console | Own | No | No | No |
| Waive a no-show or late-cancellation fee | Operator Console | Own | No | No | No |
| View the ledger and every carrier's balance | Operator Console | Own | No | No | Read |
| Download monthly netting statements (Pro) | Operator Console | Own | No | No | Read |
| Upgrade to Pro / manage the subscription | Operator Console | Own | No | No | Read |
| Configure outbound webhooks (Pro) | Operator Console | Own | No | No | No |
| Find a facility by booking code and view its free/busy availability | Carrier Portal | No | No | Yes | Read |
| Book an appointment | Carrier Portal | No | No | Own | No |
| Reschedule an own appointment (only before the late-cancellation window) | Carrier Portal | No | No | Own | No |
| Cancel an own appointment (fee if inside the window) | Carrier Portal | No | No | Own | No |
| Download the gate pass PDF | Carrier Portal | No | No | Own | No |
| View own charges, credits and balance per operator | Carrier Portal | No | No | Own | No |
| Pay an outstanding balance by UPI or card | Carrier Portal | No | No | Own | No |
| Download own payment receipts and monthly statements | Carrier Portal | No | No | Own | No |
| Invite or remove carrier team members | Carrier Portal | No | No | Own | No |
| List all organizations; suspend or reactivate one | Admin area | No | No | No | Yes |
| Open Bull Board at `/admin/queues` (inspect, retry or remove jobs) | Admin area | No | No | No | Yes |

### 3.6 Tenant isolation and privacy rules

RBAC answers "may this kind of user do this kind of action?". **Tenant isolation** answers the second question: "may this user touch this particular record?". Both checks run on every request.

1. **Every query is scoped to the caller's organization.** An operator's queries only ever reach facilities owned by that operator. A dispatcher's queries only ever reach appointments whose carrier is the dispatcher's organization.
2. **Another tenant's records look like they do not exist.** If Priya requests an appointment ID that belongs to Konkan Freight Lines, BayPulse answers `404 Not Found`, not `403 Forbidden`. A `403` would confirm that the ID is real, which leaks information.
3. **Carriers never see each other.** The availability grid shown to carriers only says how many doors are free at each start time. It never reveals which carrier holds the other bookings.
4. **Suspended organizations are locked out.** When a platform admin suspends an organization, all its users receive `403` on their next request. Existing appointments stay in the database so the history is not lost.
5. **The gate clerk's scope is the whole operator.** A gate clerk can act on every facility of their own operator, choosing the facility from a menu. Restricting clerks to one facility would need an extra table, which we leave out to keep within 11 tables.

---

## 4. End-to-End Business Workflows & Appointment State Machine

This section follows one appointment from configuration to payment. All timelines use **Bhiwandi DC-1** and these participants:

- **Meera**, `OPERATOR_ADMIN` at Sahyadri Warehousing (on the Pro plan, because the Free plan allows only 4 doors).
- **Ravi**, `GATE_CLERK` at Sahyadri Warehousing.
- **Priya**, `CARRIER_DISPATCHER` at Sharma Roadways.

Times are facility-local (India Standard Time, written IST, which is UTC + 5 hours 30 minutes) unless marked with a `Z`, which means UTC.

### 4.1 The appointment state machine

A **state machine** is a fixed list of states an object can be in, plus the only transitions allowed between them. Any change not on the list is refused. This makes the appointment's life predictable and easy to test.

```mermaid
stateDiagram-v2
    [*] --> CONFIRMED: carrier books
    CONFIRMED --> CHECKED_IN: gate clerk checks the truck in before grace ends
    CONFIRMED --> CANCELLED: carrier or operator cancels
    CONFIRMED --> NO_SHOW: timer fires at slot start plus grace
    CHECKED_IN --> AT_DOOR: truck docks, the door must be empty
    AT_DOOR --> COMPLETED: truck departs, fees are posted
    COMPLETED --> [*]
    CANCELLED --> [*]
    NO_SHOW --> [*]
```

| From | To | Who triggers it | Guard (what must be true) | Money effect |
|---|---|---|---|---|
| (new) | `CONFIRMED` | `CARRIER_DISPATCHER` | Inside opening hours and booking horizon, starts at least 30 minutes from now, daily cap not reached, a door of the right type is free for the whole time range | None |
| `CONFIRMED` | `CHECKED_IN` | `GATE_CLERK` or `OPERATOR_ADMIN` | Current time is on the appointment's day and not later than slot start + grace | None (free-time clock starts) |
| `CONFIRMED` | `CANCELLED` | Dispatcher, or operator admin | Current time is earlier than slot start + grace | Late-cancellation fee only if a carrier cancels inside the window |
| `CONFIRMED` | `NO_SHOW` | System timer | Current time is at or after slot start + grace, and the truck has not checked in | No-show fee |
| `CHECKED_IN` | `AT_DOOR` | Gate clerk or operator admin | No other appointment is currently `AT_DOOR` on the same door | None |
| `AT_DOOR` | `COMPLETED` | Gate clerk or operator admin | None beyond being `AT_DOOR` | Lumper fee and detention, netted |

`COMPLETED`, `CANCELLED` and `NO_SHOW` are **terminal states**: nothing can happen to the appointment's status after them. Some events change details without changing the status: `RESCHEDULED` (new time), `DOOR_CHANGED` (new door), `PALLETS_UPDATED`, `PAYMENT_CAPTURED` and `FEE_WAIVED`. Every event, whether it changes the status or not, is written to the `appointment_events` history table (Section 5).

#### The conditional update guard

Two people (or a person and a timer) can try to change the same appointment at the same moment. BayPulse never reads the status in one step and writes it in a later step, because the status could change in between. Instead, the check and the change happen in **one SQL statement**:

```sql
UPDATE appointments
SET    status = 'CHECKED_IN'
WHERE  id = '5b0e...'            -- the appointment
AND    status = 'CONFIRMED'      -- the expected current status (the guard)
RETURNING id;
```

- If the appointment is still `CONFIRMED`, one row is updated and returned. The check-in succeeds.
- If something else already changed it (for example the no-show timer marked it `NO_SHOW`), the `WHERE` clause matches zero rows. The API answers `409 Conflict` with a message such as "This appointment is no longer CONFIRMED (current status: NO_SHOW)".

Why this is safe even when both arrive in the same millisecond: in PostgreSQL an `UPDATE` **locks the row** it changes until its **transaction** (a group of statements that succeed or fail together) finishes. A second `UPDATE` on the same row waits. Under PostgreSQL's default **isolation level**, called **READ COMMITTED** (the rule that each statement only sees data that other transactions have already committed), the waiting `UPDATE` re-checks its `WHERE` clause against the newly committed row once the first transaction commits. It finds `status = 'NO_SHOW'`, matches nothing, and no second change happens. Section 7.3 walks through this race with timestamps.

### 4.2 Facility configuration and the daily availability grid

#### Configuration

Meera creates Bhiwandi DC-1 with the settings in the table at the start of Section 2, then adds doors D1 to D12. Rules checked when saving:

- `closes_at` must be after `opens_at`, and the open duration must be a whole number of slots (16 hours = 32 slots of 30 minutes).
- Every money setting is a whole number of paise, zero or more.
- The facility gets a unique **booking code**, for example `BHW1-7KQ2`, which Meera shares with her carriers. A carrier needs this code to find the facility, so facilities are not publicly listed.
- Plan limits are enforced: a Free operator cannot create a second facility or a fifth active door (Section 6).

Changing a fee affects only charges calculated after the change. Money already calculated is frozen in the ledger, so old charges never change.

#### What the availability grid is

The **availability grid** is the answer to the question "for this facility, on this date, for this door type, how many doors are free at each slot start time?". It is the most frequently requested piece of data in the system, because dispatchers check it repeatedly while planning.

Example response for Monday 14 December 2026, `REEFER` doors (D9 to D12):

```json
{
    "facilityId": "f3c1...",
    "date": "2026-12-14",
    "timezone": "Asia/Kolkata",
    "doorType": "REEFER",
    "slotMinutes": 30,
    "slots": [
        { "startsAt": "06:00", "freeDoors": 4 },
        { "startsAt": "09:30", "freeDoors": 3 },
        { "startsAt": "10:00", "freeDoors": 2 },
        { "startsAt": "10:30", "freeDoors": 2 }
    ]
}
```

(The real response contains all 32 slots; only four are shown.) To book 2 slots starting at 10:00, a single door must be free for both 10:00 and 10:30. The grid shows free counts per slot; the booking step (Section 4.3) checks the full time range on each door.

#### How the grid is computed

1. Generate the 32 slot start times from opening and closing hours in facility-local time.
2. Load the active doors of the requested type.
3. Load every appointment on those doors whose status is `CONFIRMED`, `CHECKED_IN` or `AT_DOOR` and whose time range overlaps the day.
4. For each slot, count the doors that have no appointment overlapping that slot.

#### Cache-aside with Redis

Steps 2 to 4 cost several database queries. Because many dispatchers request the same grid, BayPulse uses the **cache-aside** pattern, in which the application itself manages the cache:

1. **Read path:** look for the Redis key `avail:{facilityId}:{date}:{doorType}`, for example `avail:f3c1...:2026-12-14:REEFER`. If found (a **cache hit**), return it directly. If not found (a **cache miss**), compute the grid from PostgreSQL, store it in Redis with a **TTL (time to live)** of 60 seconds, after which Redis deletes the key automatically, and return it.
2. **Write path:** whenever a booking, cancellation, reschedule, door move, no-show or door deactivation changes that facility's door time on a date, BayPulse **deletes** the affected keys immediately **after the database transaction commits** (Section 7.4 explains why the timing matters).

The cache never decides whether a booking succeeds. A slightly out-of-date grid can only make a dispatcher try a slot that has just been taken; the booking step then answers `409 Conflict`. Correctness lives in PostgreSQL; the cache only provides speed.

#### Timezone handling with `@date-fns/tz`

PostgreSQL stores each appointment's time range as `tstzrange`, a range of two `timestamptz` values (timestamps stored as UTC instants). The facility's timezone is used only to convert between facility-local clock times and UTC.

- **India example:** "Monday 14 December 2026, 10:00 in `Asia/Kolkata`" is `2026-12-14T04:30:00Z`. A 2-slot booking from 10:00 to 11:00 IST is stored as `[2026-12-14 04:30:00+00, 2026-12-14 05:30:00+00)`. The `[` means the start instant is included; the `)` means the end instant is excluded, so a booking ending at 11:00 and another starting at 11:00 do not overlap.
- **Why a library is needed:** India has no daylight saving time, but many countries do, and an operator could open a facility abroad. In the US, daylight saving time began on Sunday 8 March 2026, when clocks jumped from 02:00 to 03:00. In `America/Chicago`, 06:00 on Saturday 7 March was `12:00Z` (UTC − 6), but 06:00 on Sunday 8 March was `11:00Z` (UTC − 5). Code that computes "Sunday 06:00" by adding 24 hours to Saturday's `12:00Z` is wrong by one hour that day. `@date-fns/tz` builds each local time from the calendar date and the timezone rules (`new TZDate(2026, 2, 8, 6, 0, 'America/Chicago')`; months count from 0, so 2 is March), so the conversion is always correct.
- **The facility's day** is the range from local midnight to the next local midnight, converted to UTC. For `Asia/Kolkata` on 14 December 2026 that is `[2026-12-13T18:30:00Z, 2026-12-14T18:30:00Z)`. The daily cap counts appointments that start inside this range.

### 4.3 The atomic booking flow

#### Timeline

| When (IST) | What happens |
|---|---|
| Fri 11 Dec 2026, 15:02 | Priya enters booking code `BHW1-7KQ2` in the Carrier Portal and opens Monday 14 December, `REEFER`. The grid shows 2 free reefer doors at 10:00 and 10:30. |
| 15:03:10 | Priya books 10:00 to 11:00 (2 slots), declares 24 pallets, load reference `PO-88412`. |
| 15:03:10.040 | BayPulse answers `201 Created`: door D9, status `CONFIRMED`. |
| 15:03:12 | The gate pass PDF is ready; the portal receives a live `document.ready` event and enables the download button. |
| 15:03:15 | A confirmation email arrives (captured by Mailpit during development). |
| Mon 14 Dec, 08:00 | The reminder email is sent (2 hours before the slot). |
| Mon 14 Dec, 10:30 | The no-show check runs (slot start + 30 minutes grace). |

#### The request and the response

```http
POST /api/v1/facilities/f3c1.../appointments
Authorization: Bearer eyJhbGciOi...
Idempotency-Key: 6f1c2a9e-4b7d-4e0a-9c55-2d1f8e3b7a10
Content-Type: application/json

{
    "date": "2026-12-14",
    "startTime": "10:00",
    "slotCount": 2,
    "doorType": "REEFER",
    "palletCount": 24,
    "loadReference": "PO-88412"
}
```

```json
{
    "success": true,
    "data": {
        "id": "5b0e...",
        "status": "CONFIRMED",
        "door": "D9",
        "doorType": "REEFER",
        "startsAt": "2026-12-14T04:30:00.000Z",
        "endsAt": "2026-12-14T05:30:00.000Z",
        "palletCount": 24,
        "loadReference": "PO-88412",
        "gatePass": { "status": "GENERATING" }
    }
}
```

The dispatcher chooses a time and a door type; **BayPulse chooses the door** (the first free door of that type in a fixed order). Section 8.3 lets you change this.

#### The order of operations

```mermaid
sequenceDiagram
    participant CP as Carrier Portal
    participant API as Express API
    participant R as Redis
    participant PG as PostgreSQL
    participant Q as BullMQ
    CP->>API: POST appointments with Idempotency-Key
    API->>R: rate-limit check (Lua script)
    API->>R: claim idempotency key as IN_FLIGHT
    API->>PG: BEGIN, lock facility, check cap, lock door, insert, COMMIT
    API->>R: delete cached grids, publish live events
    API->>Q: add reminder, no-show check, gate pass and email jobs
    API->>R: store final response as DONE for 24 hours
    API-->>CP: 201 Created
```

#### Step 1: the atomic sliding-window rate limiter (Redis Lua)

A **rate limiter** caps how many requests an organization may send per minute. It protects the system from overload and stops "slot sniping" bots, which are scripts some carriers run to grab popular slots the instant they appear.

BayPulse uses a **sliding window**: at every request it counts how many requests the same key made in the **last 60 seconds**, measured back from this exact moment. A simpler **fixed window** (counting per clock minute, 10:00:00 to 10:00:59) has a known flaw: a client can send 60 requests at 10:00:59 and 60 more at 10:01:00, which is 120 requests in 2 seconds while never exceeding "60 per minute".

The window is stored as a Redis **sorted set**: a set of unique members, each with a numeric score, kept ordered by score. Each request is one member, scored by its arrival time in milliseconds. The check runs as a **Lua script**, a small program that Redis executes as one indivisible step, so no other command can run between "count" and "add":

```lua
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])

redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
local used = redis.call('ZCARD', KEYS[1])

if used >= limit then
    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    return { 0, used, tonumber(oldest[2]) + window - now }
end

redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return { 1, used + 1, 0 }
```

- `ZREMRANGEBYSCORE` removes requests older than 60 seconds; `ZCARD` counts what remains; `ZADD` records this request; `PEXPIRE` makes Redis delete an idle key after 60 seconds.
- The script returns: allowed (1 or 0), requests used, and how many milliseconds until a slot frees up.
- **Why `redis.call('TIME')`:** the script uses Redis's own clock. Three API pods whose clocks differ by 300 milliseconds would otherwise disagree about which requests are inside the window.
- **Why not two separate commands from Node.js:** with `ZCARD` then `ZADD` as separate network calls, two pods could both read `used = 59`, both decide "allowed", and both add, giving 61. The Lua script makes count-and-add one step.

It is registered once with `ioredis` and then called like any built-in command:

```typescript
redis.defineCommand('slidingWindowLimit', { numberOfKeys: 1, lua: SLIDING_WINDOW_LUA });

const [allowed, used, retryAfterMs] = await redis.slidingWindowLimit(key, 60000, limit, requestId);
```

**Which key and which limit** (the paying operator decides; Section 8.4 offers an alternative):

| Caller | Redis key | Limit per 60 seconds |
|---|---|---|
| Carrier, on routes about one facility (availability, booking) | `rl:{carrierOrgId}:{operatorOrgId}` | 60 if that operator is Free, 600 if Pro |
| Carrier, on other routes (own appointments, balances) | `rl:{carrierOrgId}` | 60 |
| Operator users | `rl:{operatorOrgId}` | 60 if Free, 600 if Pro |
| Not logged in (login, sign-up, OAuth callbacks) | `rl:ip:{ipAddress}` | 20 |

A refused request gets `429 Too Many Requests` with a `Retry-After` header (seconds to wait). Every response carries `RateLimit-Limit` and `RateLimit-Remaining` headers. The Razorpay webhook route is not rate-limited, because refusing a payment notification would only cause Razorpay to retry it later.

#### Step 2: Stripe-style idempotency

An **idempotent** operation gives the same result no matter how many times it is repeated. Booking is not naturally idempotent: if Priya's mobile network drops just after she presses "Book", her browser retries, and without protection she could end up with two bookings. The client therefore sends an `Idempotency-Key` header, a fresh random UUID for each new user action, reused only when retrying that same action. BayPulse requires it on booking, rescheduling, payment checkout and subscription checkout.

BayPulse stores one Redis record per key at `idem:{organizationId}:{idempotencyKey}`. It holds the state (`IN_FLIGHT` or `DONE`), a **fingerprint** of the request (a SHA-256 hash of the HTTP method, the route and the JSON body with its keys sorted), and, once finished, the HTTP status and response body.

| Situation | BayPulse's answer |
|---|---|
| New key | Atomically claim it with `SET ... NX PX 60000` (`NX` = only if it does not exist yet; `PX 60000` = expire after 60 seconds), run the request, then save the response as `DONE` for 24 hours |
| Same key, same payload, first request finished | **Replay** the saved status and body exactly, plus the header `Idempotent-Replayed: true`. Nothing runs twice. |
| Same key, **different** payload | `422 Unprocessable Entity`, error code `IDEMPOTENCY_KEY_REUSED`. A key may only ever mean one request. |
| Same key, first request **still running** | `409 Conflict`, error code `REQUEST_IN_PROGRESS`, with `Retry-After: 1` |
| First request failed with a server error (`5xx`) | The key is deleted so the client can safely retry, because the database transaction rolled back and nothing happened |

- Business outcomes such as "no door free" (`409 SLOT_UNAVAILABLE`) are saved and replayed like successes, because they are the real answer to that request.
- The `IN_FLIGHT` claim expires after 60 seconds. If an API pod crashes mid-request, the key does not stay blocked forever.
- Keys are scoped to the organization, so two carriers that happen to send the same UUID never collide.

#### Step 3: the booking transaction (two row locks)

```sql
BEGIN;

SELECT max_daily_appointments FROM facilities WHERE id = $facility FOR UPDATE;

SELECT count(*)
FROM   appointments a
JOIN   dock_doors d ON d.id = a.dock_door_id
WHERE  d.facility_id = $facility
AND    a.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR', 'COMPLETED')
AND    lower(a.slot) >= $dayStartUtc AND lower(a.slot) < $dayEndUtc;

SELECT d.id
FROM   dock_doors d
WHERE  d.facility_id = $facility AND d.door_type = 'REEFER' AND d.is_active
AND    NOT EXISTS (
           SELECT 1 FROM appointments a
           WHERE  a.dock_door_id = d.id
           AND    a.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR')
           AND    a.slot && tstzrange($start, $end, '[)')
       )
ORDER  BY d.id
LIMIT  1;

SELECT id FROM dock_doors WHERE id = $chosenDoor FOR UPDATE;
-- re-run the overlap check for the chosen door now that it is locked

INSERT INTO appointments (id, dock_door_id, carrier_org_id, slot, pallet_count, load_reference, status)
VALUES ($id, $chosenDoor, $carrier, tstzrange($start, $end, '[)'), 24, 'PO-88412', 'CONFIRMED');

INSERT INTO appointment_events (appointment_id, event_type, actor_user_id, occurred_at)
VALUES ($id, 'CONFIRMED', $priyaUserId, now());

COMMIT;
```

`SELECT ... FOR UPDATE` reads a row and **locks** it: any other transaction that tries to lock or update the same row must wait until this transaction commits or rolls back. Prisma (our database library) cannot produce `FOR UPDATE` from its normal query builder, so these statements run as raw SQL (`$queryRaw`) inside a Prisma interactive transaction.

**Why lock the facility row?** Without it, two bookings on different doors could each count 59 of 60 appointments, both pass the cap check, and both insert, giving 61. Each transaction only read rows, so neither saw a conflict. This anomaly is called **write skew**: two transactions read overlapping data, each writes something different, and together they break a rule that each one checked on its own. Locking a shared parent row (the facility) forces new bookings at one facility to take turns.

**Why also lock the door row?** Moving an appointment to another door (Section 4.4) changes a door's timeline without changing the day's appointment count, so a move locks only the doors involved, not the facility. The door lock stops a booking and a move from claiming the same door time at the same moment.

**Lock order rule (applies to every transaction in BayPulse):** facility row first, then door rows in ascending ID order, then appointment rows. Section 7.2 shows the deadlock this rule prevents.

#### Step 4: the last line of defence, a `btree_gist` exclusion constraint

Even if a future code change forgets a lock, PostgreSQL itself refuses overlapping bookings:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE appointments
    ADD CONSTRAINT appointments_no_overlap_per_door
    EXCLUDE USING gist (dock_door_id WITH =, slot WITH &&)
    WHERE (status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR'));
```

- An **exclusion constraint** says: no two rows may match on all of these comparisons at once. Here: same door (`=`) **and** overlapping time ranges (`&&`), counting only active statuses.
- **GiST** (Generalized Search Tree) is an index type that can answer "do these ranges overlap?" quickly. The `btree_gist` extension lets a GiST index also handle plain equality on ordinary columns such as `dock_door_id`.
- A violating `INSERT` fails with error code `23P01` (`exclusion_violation`). BayPulse turns it into `409 SLOT_UNAVAILABLE`.
- Cancelled and no-show appointments are excluded by the `WHERE` clause, so their time becomes bookable again automatically.
- Prisma cannot describe this constraint in its schema file, so it is added as hand-written SQL inside a Prisma migration.

A companion rule makes physical double-docking impossible: at most one truck can be `AT_DOOR` at any door.

```sql
CREATE UNIQUE INDEX one_truck_at_each_door ON appointments (dock_door_id) WHERE status = 'AT_DOOR';
```

#### Step 5: after the commit

These steps run only after `COMMIT` succeeds, in this order:

1. **Invalidate the cache:** delete `avail:f3c1...:2026-12-14:REEFER`.
2. **Publish live events** to Redis channels (Section 4.4 explains how they reach browsers).
3. **Schedule timers** as BullMQ **delayed jobs**, jobs that BullMQ holds in Redis until a given time and then hands to a worker:
   - `reminder`, due Mon 14 Dec 08:00 IST (slot start − 2 hours). Skipped if the booking is made less than 2 hours before the slot.
   - `no-show-check`, due Mon 14 Dec 10:30 IST (slot start + grace).
   - Job IDs are deterministic, for example `noshow:5b0e...:1797222600000` (appointment ID plus slot start in milliseconds). BullMQ ignores a second job with the same ID, so a retried request cannot create duplicate timers.
4. **Queue the gate pass and confirmation email** as immediate jobs.
5. **Save the idempotency record** as `DONE` and send `201 Created`.

**Timers are reminders to check, not commands.** When a timer fires, the worker re-reads the appointment from PostgreSQL and acts only if the conditions still hold. Because the slot start is part of the job ID, timers belonging to an old slot (after a reschedule) find a different slot start in the database and do nothing.

#### Step 6: the gate pass PDF and the presigned URL

A worker builds the gate pass with **`pdfkit`**, a library that writes PDF files as a stream of drawing commands without starting a browser, so it needs only a few megabytes of memory. The page shows the facility, door D9, the local date and time, the carrier, `PO-88412`, the pallet count, and a QR code (made with the `qrcode` library) that encodes the appointment ID for the gate clerk's scanner.

The file is uploaded with the AWS SDK v3 to the bucket `baypulse-documents` at the **deterministic** key `gate-passes/5b0e....pdf` (derived from the appointment ID). Running the job twice simply overwrites the same file, and the database needs no column to remember where the file is.

When Priya clicks "Download gate pass", the API checks that the appointment belongs to her organization, then creates a **presigned URL**: a temporary download link containing an expiry time and a cryptographic signature, valid for exactly one file. Anyone holding it can download that file for 15 minutes (`expiresIn: 900` seconds) without any cloud credentials; after that, S3 refuses it. During development the same code talks to **Floci** at `http://localhost:4566` instead of real AWS, by setting `AWS_ENDPOINT_URL`. If the worker has not finished yet, the API answers `202 Accepted` with `{ "status": "GENERATING" }` and the portal waits for the `document.ready` event.

#### Rescheduling (carrier)

Priya may move a `CONFIRMED` appointment to another time while the current time is still earlier than slot start − 240 minutes (before the late-cancellation window opens). Inside the window she must cancel instead. A reschedule follows the booking rules for the new time and the global lock order: the facility row (only if the date changes, because then the new day's cap must be checked), then the old and new door rows in ascending ID order, then the appointment row. It writes a `RESCHEDULED` event recording the old and new times, invalidates the cached grids for both dates, and replaces both timers.

### 4.4 Gate check-in, the detention timer, dock assignment and the Live Yard Board

#### Timeline (Monday 14 December 2026)

| When (IST) | Actor | What happens | Status after |
|---|---|---|---|
| 08:00 | System | Reminder email to Sharma Roadways | `CONFIRMED` |
| 09:52 | Ravi | Scans the QR code on the driver's gate pass, presses **Check in**. The truck is early, so the appointment counts as on time. | `CHECKED_IN` |
| 09:52 | System | Free-time clock start = later of (09:52, 10:00) = **10:00**. A `detention-alert` delayed job is scheduled for 10:00 + 120 minutes = **12:00**. The truck appears in the **yard queue** panel of the Live Yard Board. | `CHECKED_IN` |
| 10:05 | Ravi | D9 is empty. Presses **Send to door**. The D9 tile turns teal on every connected screen. | `AT_DOOR` |
| 10:30 | System | The no-show check runs, re-reads the appointment, finds `AT_DOOR`, and does nothing. | `AT_DOOR` |
| 12:00 | System | The detention alert runs, finds the truck still `AT_DOOR`, publishes `detention.started` and emails Meera: "Truck for PO-88412 at D9 has entered detention: ₹200 per completed 15 minutes." The D9 tile turns amber and shows a running minutes counter. | `AT_DOOR` |
| 12:52 | Ravi | Corrects the pallet count from 24 to 26, then presses **Complete departure** (Section 4.5). | `COMPLETED` |

#### Check-in rules

- The guard is: the appointment is `CONFIRMED`, today is the appointment's facility-local day, and the database clock `now()` is not later than slot start + grace. Using PostgreSQL's clock everywhere (instead of each server's own clock) means the check-in guard and the no-show timer judge the deadline with the same clock.
- **Clerks cannot type times.** BayPulse records the server's time at the moment the button is pressed, in an `appointment_events` row that can never be edited. Because neither side can alter the timestamps, both the operator and the carrier can trust them, which removes the detention dispute from Section 1.3.
- A late truck (for example checking in at 10:20 for a 10:00 slot) is accepted but counted as late for On-Time %, and its free-time clock starts at 10:20.

#### The detention alert is information, not billing

The `detention-alert` job (ID `detention:{appointmentId}`) only sends a warning so the operator can act, for example by adding workers to the dock. **Detention money is never calculated by a timer.** It is calculated once, at departure, from the stored timestamps. If the alert job were lost entirely, the money would still be correct. This is a deliberate rule: background jobs may be delayed, retried or lost, so nothing financial may depend on them running at an exact moment.

#### Dock assignment and moving an appointment to another door

The truck goes to the door chosen at booking. If that door is still occupied, for example because the previous truck is overstaying, Ravi first moves the appointment to another free door of the same type:

1. Lock both door rows **in ascending ID order** (D9 and D11 in our example), then lock the appointment row.
2. Check that the new door belongs to the same facility, has the same type, is active, and has no active appointment overlapping this appointment's time range.
3. Update `dock_door_id`, write a `DOOR_CHANGED` event recording the old and new doors, commit, then publish the change.

Only `CONFIRMED` and `CHECKED_IN` appointments can be moved; a truck that is physically `AT_DOOR` cannot be. The `AT_DOOR` transition itself is protected by the unique index `one_truck_at_each_door` (Section 4.3): if two clerks try to send two trucks to D9 at the same moment, the database accepts one and rejects the other with a unique-violation error, which BayPulse turns into `409 DOOR_OCCUPIED`.

#### The Live Yard Board

What it shows:

- One row per door (D1 to D12), a time axis from 06:00 to 22:00 and a vertical line at the current time.
- One tile per appointment, coloured by status: scheduled (`CONFIRMED`), at door, in detention (an `AT_DOOR` or `CHECKED_IN` truck whose free time has run out), completed, cancelled or no-show. Every tile also shows a text label and an icon, so the board can be read without relying on colour.
- A **yard queue** panel: trucks that are `CHECKED_IN` but not yet at a door, with how long each has been waiting.

#### How live updates reach every screen: SSE and Redis Pub/Sub

**Server-Sent Events (SSE)** keep a single HTTP response open (`Content-Type: text/event-stream`) so the server can write new messages into it whenever something happens. The browser's board opens `GET /api/v1/stream/facilities/{facilityId}` and receives messages in this plain-text format:

```text
event: appointment.status_changed
data: {"appointmentId":"5b0e...","door":"D9","status":"AT_DOOR","occurredAt":"2026-12-14T04:35:00.000Z"}

event: detention.started
data: {"appointmentId":"5b0e...","door":"D9","clockStartedAt":"2026-12-14T04:30:00.000Z"}

: keep-alive
```

The `: keep-alive` line is an SSE comment the server sends every 25 seconds, so that proxies and load balancers do not close a connection that looks idle.

**The multi-pod problem.** In production several identical API pods run behind a load balancer. Ravi's browser may be connected to pod A while Meera's board is connected to pod B. When Ravi checks a truck in, pod A handles the request, but pod B also has to update Meera's screen, and pods do not share memory.

**The solution is Redis Pub/Sub** (publish/subscribe): any process can **publish** a message to a named channel, and Redis instantly delivers it to every process currently **subscribed** to that channel.

1. After committing the check-in, pod A runs `PUBLISH yard:{facilityId} <event JSON>`.
2. Every pod with at least one board open for that facility is subscribed to `yard:{facilityId}`.
3. Pods A and B both receive the message and write it to their own open SSE connections. Ravi's and Meera's screens both update.

| Channel | Who listens | Example events |
|---|---|---|
| `yard:{facilityId}` | Operator Console boards for that facility | `appointment.created`, `appointment.status_changed`, `appointment.door_changed`, `detention.started` |
| `availability:{facilityId}` | Carrier Portal screens showing that facility's grid | `availability.changed` (with the date, so the portal reloads that grid) |
| `carrier:{carrierOrgId}` | That carrier's portal screens | `document.ready`, `payment.captured`, `appointment.status_changed` |

**Pub/Sub has no memory.** A message published while a pod is briefly disconnected from Redis is never delivered to it. BayPulse therefore uses a **snapshot plus stream** approach: whenever the browser connects or reconnects, it first downloads the current state of the board through the normal REST API, then applies live events on top. Each event carries the appointment's full current status rather than a change ("now `AT_DOOR`", not "moved one step forward"), so receiving the same event twice is harmless.

Workers publish too: the detention alert publishes `detention.started`, and the PDF worker publishes `document.ready`.

### 4.5 Departure: automatic detention and lumper fee calculation

When Ravi presses **Complete departure** at 12:52, one database transaction does all of the following:

1. Lock the appointment row (`SELECT ... FOR UPDATE`) and confirm it is `AT_DOOR`.
2. Read the slot start, the check-in time (from the `CHECKED_IN` event), the final pallet count and the facility's current rates. The departure time is the database clock `now()`.
3. Calculate the charges using only integers.
4. Change the status to `COMPLETED` (with the conditional guard from Section 4.1) and write a `COMPLETED` event.
5. Write the netting journal for that event into `ledger_entries` (Section 4.6).
6. `COMMIT`. At this moment PostgreSQL runs the balance trigger. If the journal does not balance, everything in steps 4 to 5 is rolled back.
7. After the commit: delete the cached balance, publish live events, and queue an email to Sharma Roadways ("Net amount due: ₹440. Pay online.").

#### Worked example (appointment `PO-88412`)

| Quantity | Calculation | Result |
|---|---|---|
| Slot start | booked | 10:00 |
| Check-in | `CHECKED_IN` event | 09:52 |
| At door | `AT_DOOR` event | 10:05 |
| Departure | `COMPLETED` event | 12:52 |
| Turn time | 12:52 − 09:52 | 180 minutes |
| Yard wait / door time | 09:52 to 10:05 / 10:05 to 12:52 | 13 minutes / 167 minutes |
| Free-time clock start | later of (09:52, 10:00) | 10:00 |
| Billable dwell | 12:52 − 10:00 | 172 minutes |
| Excess over free time | 172 − 120 | 52 minutes |
| Detention blocks | `floor(52 / 15)` | 3 |
| Detention | `3 × 20000` | **60000 paise (₹600)**, owed by the operator |
| Lumper fee | `26 × 4000` | **104000 paise (₹1,040)**, owed by the carrier |
| Net | `104000 − 60000` | **44000 paise (₹440)**, owed by the carrier |

#### Second example: a late truck

D3 (`DRY`), slot 14:00, check-in 14:20 (late, inside grace), departure 16:41, 18 pallets. Clock start = 14:20, dwell = 141 minutes, excess = 21 minutes, blocks = `floor(21 / 15) = 1`, detention = `20000` paise, lumper = `18 × 4000 = 72000` paise, net = `52000` paise (₹520) owed by the carrier.

#### The calculation in code

```typescript
const DETENTION_BLOCK_MINUTES = 15;
const MS_PER_MINUTE = 60000;


export const calculateDepartureCharges = (input: DepartureInput): DepartureCharges => {
    const clockStartMs = Math.max(input.checkedInAtMs, input.slotStartMs);
    const dwellMinutes = Math.max(0, Math.floor((input.departedAtMs - clockStartMs) / MS_PER_MINUTE));
    const excessMinutes = Math.max(0, dwellMinutes - input.freeMinutes);
    const detentionBlocks = Math.floor(excessMinutes / DETENTION_BLOCK_MINUTES);

    return {
        dwellMinutes,
        detentionBlocks,
        detentionPaise: detentionBlocks * input.detentionBlockPaise,
        lumperPaise: input.palletCount * input.lumperPalletPaise,
    };
};
```

Partial minutes are dropped (12:52:40 counts as 12:52), and there is no division of money anywhere, so the result is always an exact whole number of paise.

### 4.6 The double-entry ledger, the netting journal and the `DEFERRABLE` balance trigger

#### Double-entry in plain terms

**Double-entry bookkeeping** is the standard accounting method in which every business event is recorded as a **journal** of at least two **lines**: one or more **debit** lines and one or more **credit** lines, with equal totals. Recording each amount twice means every rupee has a recorded source and destination, and any error shows up as a journal whose two sides do not match.

BayPulse keeps its ledger **from the warehouse operator's point of view**: it is the operator's record of what each carrier owes and why. It uses six accounts:

| Account | Meaning | A debit means | A credit means |
|---|---|---|---|
| `CARRIER_RECEIVABLE` | What a carrier owes this operator | The carrier owes more | The carrier owes less |
| `LUMPER_REVENUE` | Income from unloading fees | (reversal) | Income earned |
| `DETENTION_EXPENSE` | Cost of keeping trucks too long | Cost incurred | (reversal) |
| `NO_SHOW_REVENUE` | Income from no-show fees | (reversal, for example a waiver) | Income earned |
| `LATE_CANCEL_REVENUE` | Income from late-cancellation fees | (reversal) | Income earned |
| `GATEWAY_CLEARING` | Money collected by Razorpay on the operator's behalf, waiting to be paid out (payouts are outside our scope) | Money received | (reversal) |

Each ledger line stores only four facts: which journal it belongs to, the account, the direction (`DEBIT` or `CREDIT`), and a positive whole amount in paise. The **journal is the appointment event** that caused it: the `COMPLETED` event for a departure, `NO_SHOW` for a no-show, `PAYMENT_CAPTURED` for a payment, and so on. The carrier and operator are found through that event's appointment, so they are never copied onto ledger lines (Section 5 explains why).

#### The netting journal for `PO-88412`

Journal = the `COMPLETED` event of appointment `PO-88412`, recorded at 12:52 IST.

| Line | Account | Debit (paise) | Credit (paise) | Reason |
|---|---|---|---|---|
| 1 | `CARRIER_RECEIVABLE` | 104000 | | Carrier owes the lumper fee for 26 pallets |
| 2 | `LUMPER_REVENUE` | | 104000 | Operator earns the lumper fee |
| 3 | `DETENTION_EXPENSE` | 60000 | | Operator incurs 3 blocks of detention |
| 4 | `CARRIER_RECEIVABLE` | | 60000 | Detention reduces what the carrier owes |
| | **Totals** | **164000** | **164000** | Balanced |

The netting happens inside `CARRIER_RECEIVABLE`: `+104000 − 60000 = +44000`. No separate netting step is needed, because both amounts move the same account in opposite directions.

**The carrier's balance with this operator** is the sum over all of that pair's `CARRIER_RECEIVABLE` lines, debits minus credits. It is positive when the carrier owes the operator, and negative when the carrier has a credit (the operator owes the carrier). A credit automatically reduces the next amount the carrier is asked to pay. That balance is never stored in a column; it is always calculated with `SUM()` (Section 5.3).

#### The database-enforced balance check

PostgreSQL refuses to commit any transaction containing an unbalanced journal:

```sql
CREATE FUNCTION assert_journal_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    imbalance bigint;
BEGIN
    SELECT COALESCE(SUM(CASE direction WHEN 'DEBIT' THEN amount_paise ELSE -amount_paise END), 0)
    INTO   imbalance
    FROM   ledger_entries
    WHERE  event_id = NEW.event_id;

    IF imbalance <> 0 THEN
        RAISE EXCEPTION 'Journal % is unbalanced by % paise', NEW.event_id, imbalance;
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ledger_journal_must_balance
    AFTER INSERT ON ledger_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION assert_journal_balanced();
```

- A **trigger** is a function PostgreSQL runs automatically when rows change. A **constraint trigger** is a special kind whose timing can be postponed.
- **`DEFERRABLE INITIALLY DEFERRED`** means the check runs at `COMMIT` instead of immediately after each `INSERT`. This is essential: the four lines are inserted one at a time, so after line 1 the journal is temporarily unbalanced (104000 debit, 0 credit). An immediate check would reject every journal. A deferred check looks only at the finished journal.
- **What a bug looks like:** suppose a future code change inserts lines 1 to 3 but forgets line 4. At `COMMIT` the journal has 164000 of debits and 104000 of credits. PostgreSQL raises `Journal ... is unbalanced by 60000 paise` and rolls back **the entire transaction**, including the status change. The appointment stays `AT_DOOR`, the API answers `500`, the error is logged with its request ID, and no incorrect money is ever saved.
- **Per journal, not just per transaction.** A transaction containing one journal that is 100 paise too high and another that is 100 paise too low would balance as a whole while both journals are wrong. Checking each journal catches this.
- **Cost:** the check sums the 2 to 4 lines of one journal using the index on `event_id`, which takes microseconds.

#### The ledger is append-only

Ledger rows are never changed or deleted. A second trigger rejects any `UPDATE` or `DELETE` on `ledger_entries`, and the database user that the application connects as is not granted those permissions at all. Mistakes and waivers are corrected by adding a new, opposite **compensating journal** (Section 4.8), so the history of every change remains visible.

### 4.7 Payment: Razorpay Test Mode checkout, the signed webhook, receipts and statements

**Razorpay** is an Indian payment gateway, a service that collects UPI and card payments for merchants. Its **Test Mode** behaves like the real system but moves no real money, and costs nothing. For example, the test UPI ID `success@razorpay` always succeeds and `failure@razorpay` always fails.

#### Timeline (Monday 14 December 2026)

| When (IST) | What happens |
|---|---|
| 12:53 | Sharma Roadways receives "Net amount due: ₹440" by email. |
| 13:10:00 | Priya opens the Carrier Portal. Balance with Sahyadri Warehousing: ₹440 due. She clicks **Pay**. |
| 13:10:01 | BayPulse creates a checkout (a Razorpay **order** of 44000 paise) and opens Razorpay's payment window. |
| 13:10:30 | Priya chooses UPI and enters `success@razorpay`. Razorpay reports success to the browser. The portal shows "Payment processing". |
| 13:10:32 | Razorpay sends a signed `payment.captured` webhook to BayPulse. BayPulse verifies it and records the payment. |
| 13:10:33 | The portal receives a live `payment.captured` event: balance ₹0. The receipt PDF follows a few seconds later. |

#### Step 1: creating the checkout

`POST /api/v1/payments/checkout` with an `Idempotency-Key` and the appointment that triggered the payment.

1. Calculate the carrier's current balance with this operator. Only a positive balance can be paid.
2. Ask Razorpay to create an order for that amount, **outside** any database transaction. A database lock must never be held while waiting for a slow network call to another company's servers, because every other request needing that row would queue behind it.
3. In a short transaction: lock the carrier's organization row, re-check that the balance is unchanged and that no other checkout is open for this carrier and operator, then insert a `payments` row with status `CREATED` and the Razorpay order ID. If another tab already opened a checkout, BayPulse returns that existing checkout instead of creating a second one. A Razorpay order that ends up unused costs nothing and simply expires.
4. Schedule a `payment-expiry` delayed job for 30 minutes later, and return the order ID and amount to the browser.

#### Step 2: the browser is never trusted with money

Razorpay's window reports success to the browser, but a browser can be manipulated, so that message only changes what the screen shows. **Only the signed webhook moves money in BayPulse.**

#### Step 3: verifying the webhook over the raw body

Razorpay signs every webhook. It computes an **HMAC-SHA256** of the exact request body bytes using a secret shared only between Razorpay and BayPulse, and sends the result in the `X-Razorpay-Signature` header. **HMAC** (Hash-based Message Authentication Code) is a fingerprint that only someone holding the secret can produce. If even one byte of the body changes, the fingerprint no longer matches.

That is why the webhook route must receive the **raw** bytes. Express's global `express.json()` parser turns the body into a JavaScript object, and turning it back into text can change spacing, key order or character escaping, so the recomputed HMAC would no longer match. The webhook route is therefore registered with its own raw-body parser **before** the global JSON parser:

```typescript
app.post('/api/v1/webhooks/razorpay', express.raw({ type: 'application/json' }), handleRazorpayWebhook);
app.use(express.json({ limit: '100kb' }));
```

```typescript
const expected = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(req.body).digest();
const received = Buffer.from(req.get('X-Razorpay-Signature') ?? '', 'hex');

if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new AppError('Invalid webhook signature', 400);
}
```

`timingSafeEqual` compares the two values in **constant time**: it always takes the same time, whether the first differing byte is the first or the last. A normal comparison stops at the first difference, which lets an attacker who measures response times guess a valid signature one byte at a time.

An abbreviated `payment.captured` body:

```json
{
    "entity": "event",
    "event": "payment.captured",
    "payload": {
        "payment": {
            "entity": {
                "id": "pay_29QQoUBi66xm2f",
                "order_id": "order_9A33XWu170gUtm",
                "amount": 44000,
                "currency": "INR",
                "status": "captured",
                "method": "upi"
            }
        }
    }
}
```

Razorpay already sends amounts in paise, so no conversion is needed.

#### Step 4: recording the payment exactly once

After the signature is verified, in one transaction:

1. Find the `payments` row by `gateway_order_id` and lock it.
2. If it is already `CAPTURED`, do nothing and answer `200 OK`. This is how duplicate deliveries are absorbed (Section 7.5).
3. Check that the amount and currency match the order. A mismatch is logged as a security alert and nothing is posted.
4. Move the payment from `CREATED` (or `EXPIRED`) to `CAPTURED` with the conditional guard, storing the Razorpay payment ID, the method (`UPI` or `CARD`) and the capture time. A unique index on the Razorpay payment ID backs this up.
5. Write a `PAYMENT_CAPTURED` event and its journal:

| Account | Debit (paise) | Credit (paise) |
|---|---|---|
| `GATEWAY_CLEARING` | 44000 | |
| `CARRIER_RECEIVABLE` | | 44000 |

6. `COMMIT` (the balance trigger checks the journal). Then delete the cached balance, publish `payment.captured`, and queue the receipt PDF and email.
7. Answer `200` quickly. Razorpay retries any webhook that does not receive a `2xx` response in time.

Sharma Roadways' balance is now `44000 − 44000 = 0`.

**Payment states:** `CREATED → CAPTURED`; `CREATED → EXPIRED` (after 30 minutes without payment); `EXPIRED → CAPTURED` (a late capture is still accepted, because the customer's money has already moved and refusing to record it would lose track of it). A `payment.failed` webhook does not change the state, because the customer can retry inside the same checkout window; it only shows "payment attempt failed, please try again".

**Testing without the internet:** Razorpay cannot reach `localhost`. For one manual test BayPulse uses a free tunnel (a program that gives your laptop a temporary public HTTPS address). For automated tests and CI, a **local webhook simulator** builds the same JSON, signs it with the same secret, and posts it to the API, so no test ever depends on Razorpay being reachable.

#### Receipts and monthly netting statements

- **Receipt:** after every capture, a worker renders a receipt PDF to `receipts/{paymentId}.pdf`. The portal and the email link to it through a 15-minute presigned URL.
- **Monthly netting statement (Pro only):** at 02:00 IST on the 1st of each month, a BullMQ **repeatable job** (a job BullMQ re-creates on a schedule) produces one PDF per operator–carrier pair that had activity, at `statements/{operatorOrgId}/{carrierOrgId}/2026-12.pdf`, and emails it to both sides. Each line's description comes from the journal's other account: a `LUMPER_REVENUE` line reads "Lumper fee", a `GATEWAY_CLEARING` line reads "Payment received", and so on.

Statement for Sharma Roadways at Sahyadri Warehousing, December 2026:

| Date | Reference | Description | Amount |
|---|---|---|---|
| 1 Dec | | Opening balance | ₹0 |
| 14 Dec | PO-88412 | Lumper fee, 26 pallets | +₹1,040 |
| 14 Dec | PO-88412 | Detention credit, 3 blocks | −₹600 |
| 14 Dec | PO-88412 | Payment received (UPI) | −₹440 |
| 15 Dec | PO-88530 | Late-cancellation fee | +₹500 |
| 31 Dec | | **Closing balance (due)** | **₹500** |

### 4.8 No-show, late-cancellation and fee-waiver flows

#### No-show

| When (IST) | What happens |
|---|---|
| Mon 14 Dec, 16:00 | Konkan Freight Lines' appointment on D3 (`DRY`), 16:00 to 18:00, is due. No truck arrives. |
| 16:30:00 | The `no-show-check` job fires. In one transaction: lock the appointment; move `CONFIRMED → NO_SHOW` with the guard `status = 'CONFIRMED'` and the database-clock check `now() >= slot start + grace`; write the `NO_SHOW` event; post the journal below; commit. |
| 16:30:01 | After the commit: the cached `DRY` grid for 14 December is deleted; the yard board shows the tile as no-show; carriers viewing the facility receive `availability.changed`; Konkan Freight Lines is emailed about the ₹1,500 fee. |
| 16:30:01 onwards | D3 is bookable again from 17:00 to 18:00. The 16:30 slot cannot be booked, because every booking needs 30 minutes' notice. |

| Account | Debit (paise) | Credit (paise) |
|---|---|---|
| `CARRIER_RECEIVABLE` | 150000 | |
| `NO_SHOW_REVENUE` | | 150000 |

**Why a retried job can never charge twice:** the fee is posted in the same transaction as the status change. If the job runs a second time (a retry after a crash, or a duplicate), the guard finds `NO_SHOW` instead of `CONFIRMED`, zero rows change, and the job ends without posting anything.

#### Late cancellation

Sharma Roadways' appointment `PO-88530` is on Tuesday 15 December at 14:00 on D10 (`REEFER`). The late-cancellation window opens at 10:00 (240 minutes before). Priya cancels at 11:30.

1. In one transaction: lock the appointment, move `CONFIRMED → CANCELLED` with the guard, write a `CANCELLED` event noting that a dispatcher cancelled inside the window, and post the journal below.
2. After the commit: delete the cached grid, publish the freed time, and remove the reminder and no-show timers. If removing a timer fails, it still does nothing when it fires, because the appointment is no longer `CONFIRMED`.

| Account | Debit (paise) | Credit (paise) |
|---|---|---|
| `CARRIER_RECEIVABLE` | 50000 | |
| `LATE_CANCEL_REVENUE` | | 50000 |

If Meera (the operator) had cancelled instead, the same status change and event would be written, but no journal, because operator cancellations never charge the carrier.

Whether a fee was charged is proven by the journal attached to the `CANCELLED` event, not recalculated later. If the operator later changes its window from 4 hours to 2 hours, old cancellations keep exactly the charges they had.

#### Fee waiver (a compensating journal)

Meera learns that Konkan Freight Lines' no-show was caused by a highway closure and waives the fee. BayPulse locks the appointment, checks that it has a no-show or late-cancellation fee and has not already been waived, writes a `FEE_WAIVED` event, and posts the exact opposite of the original journal:

| Account | Debit (paise) | Credit (paise) |
|---|---|---|
| `NO_SHOW_REVENUE` | 150000 | |
| `CARRIER_RECEIVABLE` | | 150000 |

The original fee rows remain in the ledger, and the statement shows both the fee and the waiver. Nothing is ever edited or deleted.

---

## 5. Strict 3NF Conceptual Data Model Preview (11 Tables Total)

This is a **conceptual** preview: tables, key columns and the reasoning behind them. Exact column types, names and indexes are locked in `docs/02_SYSTEM_ARCHITECTURE.md`.

### 5.1 Third Normal Form in plain English

A **functional dependency** exists when knowing one column always tells you another. For example, knowing a `dock_door_id` always tells you the door's `facility_id`, because every door belongs to exactly one facility.

**Normalization** is the process of arranging tables so that each fact is stored in exactly one place. The first three normal forms build on each other:

1. **First Normal Form (1NF):** each column holds a single value, and there are no repeating column groups such as `door_1`, `door_2`, `door_3`.
2. **Second Normal Form (2NF):** in a table whose key is made of several columns, every other column depends on the **whole** key, not just part of it.
3. **Third Normal Form (3NF):** no column depends on another **non-key** column. The classic summary: every column must state a fact about the key, the whole key, and nothing but the key.

**Why it matters:** a fact stored in two places will eventually disagree with itself. If `appointments` stored `facility_id` as well as `dock_door_id`, a door move between facilities caused by a bug could leave an appointment claiming to be at facility A on a door of facility B. If the fact exists only once, that contradiction cannot be represented at all.

### 5.2 The relationships

```mermaid
erDiagram
    organizations ||--o{ facilities : "operates"
    organizations ||--o{ users : "employs"
    organizations ||--o{ subscriptions : "pays for"
    organizations ||--o{ appointments : "carrier books"
    facilities ||--o{ dock_doors : "has"
    dock_doors ||--o{ appointments : "reserved by"
    appointments ||--o{ appointment_events : "history"
    appointment_events ||--o{ ledger_entries : "journal lines"
    appointments ||--o{ payments : "settlement checkout"
    subscriptions ||--o{ payments : "subscription charge"
    payments |o--o{ appointment_events : "captured as"
    users ||--o{ oauth_accounts : "logs in with"
    users ||--o{ refresh_tokens : "sessions"
    users |o--o{ appointment_events : "acted in"
```

### 5.3 The 7 business domain tables

| Table | One row is | Key columns | Notes |
|---|---|---|---|
| `organizations` | One company account | `id`, `type` (`OPERATOR` or `CARRIER`), `name`, `status` (`ACTIVE` or `SUSPENDED`), `webhook_url` and `webhook_secret` (Pro operators only), `created_at` | Both operators and carriers live here; the type decides what they may own |
| `facilities` | One DC building | `id`, `organization_id`, `name`, `timezone`, `booking_code` (unique), `opens_at`, `closes_at`, `slot_minutes`, `max_slots_per_booking`, `grace_minutes`, `free_minutes`, `detention_block_paise`, `lumper_pallet_paise`, `no_show_fee_paise`, `late_cancel_window_minutes`, `late_cancel_fee_paise`, `max_daily_appointments` | Every setting depends only on the facility, so it is valid 3NF. A separate one-to-one "policies" table would add a join and no value. |
| `dock_doors` | One door | `id`, `facility_id`, `code` (`D9`), `door_type` (`DRY` or `REEFER`), `is_active` | Unique on `(facility_id, code)`. This is the row locked for bookings and moves. |
| `appointments` | One reservation | `id`, `dock_door_id`, `carrier_org_id`, `slot` (`tstzrange`), `pallet_count`, `load_reference`, `status` | Holds the exclusion constraint and the one-truck-per-door unique index |
| `appointment_events` | One thing that happened to an appointment | `id`, `appointment_id`, `event_type`, `actor_user_id` (empty for system timers), `occurred_at`, `payment_id` (only for `PAYMENT_CAPTURED`), `details` (JSON, audit text only) | Append-only. The source of every timestamp, and the header of every ledger journal. |
| `ledger_entries` | One journal line | `id`, `event_id`, `account`, `direction` (`DEBIT` or `CREDIT`), `amount_paise` (`CHECK > 0`) | Append-only, guarded by the deferred balance trigger |
| `payments` | One Razorpay order | `id`, `appointment_id` or `subscription_id` (exactly one is filled, enforced by `CHECK (num_nonnulls(appointment_id, subscription_id) = 1)`), `amount_paise`, `status`, `method`, `gateway_order_id` (unique), `gateway_payment_id` (unique), `captured_at`, `created_at` | `captured_at` is Razorpay's capture time, a different fact from the time BayPulse recorded the event |

### 5.4 The 4 infrastructure tables

| Table | One row is | Key columns | Notes |
|---|---|---|---|
| `users` | One person who can log in | `id`, `organization_id` (empty only for `PLATFORM_ADMIN`), `email` (unique), `password_hash` (empty for users who only use Google or GitHub), `display_name`, `role`, `email_verified_at`, `created_at` | Passwords are stored only as a slow, salted **argon2id** hash: a one-way transformation that cannot be reversed into the password and is deliberately expensive to guess |
| `oauth_accounts` | One link between a user and a Google or GitHub identity | `id`, `user_id`, `provider`, `provider_user_id` | Unique on `(provider, provider_user_id)`; this is what makes automatic account linking safe |
| `refresh_tokens` | One long-lived login session token | `id`, `user_id`, `family_id`, `token_hash` (unique), `expires_at`, `revoked_at`, `replaced_by_id`, `created_at` | See **refresh token rotation** below |
| `subscriptions` | One paid Pro period | `id`, `organization_id`, `plan`, `status` (`PENDING`, `ACTIVE` or `EXPIRED`), `period_start`, `period_end` | One row per paid month, so the full billing history is kept |

**Refresh token rotation, briefly.** After login the browser holds a short-lived **access token** (a signed JWT, JSON Web Token, valid for 15 minutes and sent with every request) and a long-lived **refresh token** (valid for 7 days, stored in an `httpOnly` cookie that page scripts cannot read). When the access token expires, the browser trades the refresh token for a new pair, and the old refresh token is marked as replaced. Every token descended from one login shares a `family_id`. If an old, already-replaced token is ever presented again, someone must have copied it, so BayPulse revokes the whole family and the user must log in again. Only a hash of each token is stored, so a database leak does not reveal usable tokens.

Small, short-lived values that need no history are kept in Redis instead of tables: email-verification tokens, team invitations (7 days), idempotency records, rate-limit windows and cached data. This keeps the schema at 11 tables.

### 5.5 What is deliberately not stored, and why

| Not stored | Where the value comes from | Rule it follows |
|---|---|---|
| `appointments.facility_id` | `dock_doors.facility_id` through the door | 3NF: the door already determines the facility |
| `appointments.load_type` | `dock_doors.door_type` | 3NF: the load type is always the door's type |
| Check-in time, at-door time, departure time | `appointment_events.occurred_at` of the matching events | One source of truth for every timestamp |
| `appointments.created_at`, "booked by" | The `CONFIRMED` event's `occurred_at` and `actor_user_id` | Same |
| Detention, lumper or net amounts on the appointment | The ledger lines of the `COMPLETED` journal | Money lives only in the ledger |
| Carrier, operator or date on each ledger line | The line's event, its appointment, and the appointment's door and facility | 3NF: the event determines all of them |
| Payer, payee or "purpose" on `payments` | The linked appointment (settlement) or subscription (Pro plan) | 3NF: the linked row determines them; which link is filled already tells the purpose |
| Any balance | `SUM()` over ledger lines | See Section 5.6 |
| Door utilization %, On-Time %, turn time | Calculated from events when requested | Derived values are calculated, never stored |
| "Current plan" on `organizations` | An `ACTIVE` `subscriptions` row whose period includes now | Same |

**The one deliberate "current state" column: `appointments.status`.** The current status could be worked out from the latest status-changing event, so why store it? Because the exclusion constraint, the one-truck-per-door unique index and every conditional `UPDATE ... WHERE status = <expected>` guard can only test columns of the row itself; PostgreSQL constraints cannot look at the latest row of a different table. The two can never disagree, because the status and its event are always written in the same transaction. The rule: `status` is the current state, and `appointment_events` is the history of how it got there.

**The `details` JSON column** holds human-readable audit context only, such as `{"fromDoor": "D9", "toDoor": "D11"}` or `{"pallets": {"from": 24, "to": 26}}`. The rule: anything BayPulse filters, joins or enforces is a real typed column with constraints; JSON is only for context that people read in the history view.

### 5.6 Why balances are always calculated with `SUM()`

```sql
SELECT COALESCE(SUM(CASE le.direction WHEN 'DEBIT' THEN le.amount_paise ELSE -le.amount_paise END), 0)
       AS balance_paise
FROM   ledger_entries le
JOIN   appointment_events ae ON ae.id = le.event_id
JOIN   appointments a        ON a.id  = ae.appointment_id
JOIN   dock_doors d          ON d.id  = a.dock_door_id
JOIN   facilities f          ON f.id  = d.facility_id
WHERE  le.account = 'CARRIER_RECEIVABLE'
AND    f.organization_id = $operatorOrgId
AND    a.carrier_org_id  = $carrierOrgId;
```

1. **One source of truth.** A stored `balance` column would have to be updated alongside every journal. One missed update or one bug, and the balance column and the ledger disagree, with no way to tell which one is right. A balance calculated from the ledger can never disagree with the ledger.
2. **No hot row.** A stored balance is a single row that every posting for that pair must lock and rewrite, which makes concurrent postings queue behind each other. Ledger lines are only ever inserted, so postings do not block each other.
3. **Fast enough, and cached.** A carrier–operator pair has at most a few hundred lines per month, and the query uses indexed joins, so it takes a few milliseconds. The result is also cached in Redis at `bal:{operatorOrgId}:{carrierOrgId}` for 300 seconds, and the key is deleted after every commit that posts a journal for that pair.
4. **Where this stops working:** at millions of lines per pair, a real system would add periodic **balance snapshots** (a stored "balance as of 31 December", plus a `SUM()` over newer lines only). That is a documented future optimization, outside our scope.

### 5.7 Why `SUM(integer)` returns `bigint`, and the `BigInt` serializer

- Every money column is PostgreSQL `INTEGER` (`Int` in Prisma): 32 bits, at most 2,147,483,647 paise, which is about ₹2.14 crore per single value. That is far more than any single fee.
- A **sum** of many 32-bit values can exceed 32 bits, so PostgreSQL returns `SUM(integer)` as **`bigint`** (64 bits). `COUNT(*)` also returns `bigint`, which affects the daily cap check and the utilization statistics.
- Prisma's raw queries (`$queryRaw`) return a `bigint` as a JavaScript **`BigInt`**, a separate number type for arbitrarily large whole numbers.
- `JSON.stringify` refuses `BigInt` values, so `res.json({ balance })` crashes with `TypeError: Do not know how to serialize a BigInt`. This happens even though every column is a plain `Int`, which is why it often surprises people.
- **The fix**, registered once when the application starts:

```typescript
declare global {
    interface BigInt {
        toJSON(): number | string;
    }
}

BigInt.prototype.toJSON = function (this: bigint) {
    // Paise totals stay far below 2^53, so a JSON number is exact; larger values fall back to a string
    return this <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(this) : this.toString();
};
```

`Number.MAX_SAFE_INTEGER` is 9,007,199,254,740,991. As paise, that is roughly ₹90 lakh crore, so every realistic BayPulse total is sent as an exact JSON number.

### 5.8 Index preview

| Index | Type | Serves |
|---|---|---|
| `appointments (dock_door_id, slot)` where status is active | GiST exclusion constraint | No overlapping bookings; fast "is this door free?" checks |
| `appointments (dock_door_id)` where `status = 'AT_DOOR'` | Partial unique B-tree | At most one truck physically at each door |
| `appointments (carrier_org_id, status)` | Composite B-tree | A carrier's upcoming appointments |
| `appointment_events (appointment_id, occurred_at)` | Composite B-tree | An appointment's history and timestamps |
| `ledger_entries (event_id)` | B-tree | The balance trigger and journal lookups |
| `payments (gateway_order_id)`, `payments (gateway_payment_id)` | Unique B-tree | Webhook lookup and duplicate protection |
| `dock_doors (facility_id, code)`, `facilities (booking_code)`, `users (email)`, `oauth_accounts (provider, provider_user_id)`, `refresh_tokens (token_hash)` | Unique B-tree | Uniqueness rules |
| `subscriptions (organization_id, status, period_end)` | Composite B-tree | "Is this operator Pro right now?" |

A **B-tree index** is PostgreSQL's default index: a sorted structure that finds matching rows without scanning the whole table. A **composite** index covers several columns in a fixed order and helps queries that filter on its first column, or its first and second columns together. A **partial** index covers only rows matching a condition, which keeps it small.

---

## 6. Subscription Tiers & Entitlements Gating (Free vs. Pro)

Only **operators** pay. Carriers always use BayPulse for free, but the operator's plan decides some limits that carriers experience when booking into that operator's facilities.

### 6.1 The two plans

| Capability | Free | Pro |
|---|---|---|
| Price | ₹0 | ₹2,999 per 30 days (`299900` paise) |
| Facilities | 1 | Up to 10 |
| Active dock doors per facility | 4 | Up to 40 |
| Booking horizon (how far ahead carriers may book) | 7 days | 30 days |
| Appointments, gate check-in, Live Yard Board, live updates | Yes | Yes |
| Automatic detention and lumper calculation, ledger, netting | Yes | Yes |
| Online carrier payments (UPI and card) with PDF receipts | Yes | Yes |
| Detention alert emails | Yes | Yes |
| Automated monthly netting statements (PDF, emailed to both sides) | No (the ledger is viewable on screen) | Yes |
| Outbound webhooks to the operator's own software | No | Yes |
| API rate limit for the operator's users, and for each carrier on routes about this operator's facilities | 60 requests per minute | 600 requests per minute |

The core loop (book, check in, depart, calculate, pay) works on both plans, so a Free operator gets real value and every part of the system can be demonstrated without paying. Pro sells **scale** (more facilities, doors and horizon) and **automation** (statements, webhooks, higher API limits).

### 6.2 Buying and renewing Pro

1. Meera clicks **Upgrade to Pro**. `POST /api/v1/billing/checkout` (with an `Idempotency-Key`) creates a `subscriptions` row with status `PENDING` and a `payments` row linked to it, then opens Razorpay's payment window for `299900` paise.
2. The signed `payment.captured` webhook arrives (verified exactly as in Section 4.7). In one transaction: the payment becomes `CAPTURED`, the subscription becomes `ACTIVE` with `period_start = now` and `period_end = period_start + 30 days`. If Meera renews early, the new period starts when the current one ends, so no paid days are lost.
3. After the commit: the cached entitlements key `ent:{organizationId}` is deleted, the Operator Console receives a live "plan changed" event, a renewal reminder email is scheduled for 3 days before `period_end`, and a `subscription-expiry` delayed job is scheduled for `period_end`.
4. **Subscription payments do not create ledger journals.** The ledger is the operator's record of money between the operator and its carriers. Money paid by the operator to BayPulse is recorded in `payments` and `subscriptions` only.
5. **Renewal is manual.** Automatic recurring card or UPI charges need e-mandates (standing payment authorizations registered with the bank), which are outside our scope.
6. **Expiry does not depend on the job running on time.** Every plan check compares `period_end` with the current time. The `subscription-expiry` job only marks the row `EXPIRED` and sends the email; if it runs late, no one keeps Pro features they did not pay for.

### 6.3 What happens when Pro expires (downgrade rules)

- **Nothing is deleted or cancelled.** Every existing appointment, including those more than 7 days ahead, is kept.
- **Facilities:** only the oldest facility keeps accepting new bookings; the others become read-only until the operator upgrades again.
- **Doors:** at the remaining facility, new bookings go only to the first 4 active doors in the fixed door order. The other doors keep their existing appointments but take no new ones.
- **Booking horizon:** new bookings must start within 7 days.
- **Statements and webhooks:** no new statements are generated and no new webhook deliveries are queued. Past statements stay downloadable.
- **Rate limits:** drop to 60 requests per minute as soon as the cached entitlements are refreshed (at most 300 seconds later, or immediately, because the cache is deleted on expiry).

### 6.4 The entitlements middleware

**Entitlements** are the computed limits and features an organization currently has. BayPulse calculates them from the subscription state and caches them in Redis at `ent:{organizationId}` for 300 seconds:

```json
{
    "plan": "PRO",
    "maxFacilities": 10,
    "maxDoorsPerFacility": 40,
    "bookingHorizonDays": 30,
    "monthlyStatements": true,
    "outboundWebhooks": true,
    "rateLimitPerMinute": 600
}
```

**Middleware** is a function Express runs before the route's own handler; it can let the request continue or stop it with an error. Feature checks are declared on the route:

```typescript
router.post(
    '/webhook-endpoints',
    requireRole('OPERATOR_ADMIN'),
    requireFeature('outboundWebhooks'),
    createWebhookEndpoint,
);
```

Numeric limits are checked inside the service that changes the data, in the same transaction, for example "this facility already has 4 active doors" when adding a fifth door on Free.

| Refusal | HTTP status | Error code |
|---|---|---|
| A Pro-only feature on the Free plan | `402 Payment Required` | `PRO_PLAN_REQUIRED` |
| A numeric plan limit reached (facilities, doors) | `402 Payment Required` | `PLAN_LIMIT_REACHED` |
| A carrier booking beyond the operator's horizon | `422 Unprocessable Entity` | `OUTSIDE_BOOKING_HORIZON` |
| Too many requests | `429 Too Many Requests` | `RATE_LIMITED` |

**For carriers, the facility's operator decides:** when Priya books at Bhiwandi DC-1, the booking horizon and her rate limit come from Sahyadri Warehousing's plan, not from her own organization, which has no plan.

### 6.5 Outbound webhooks (Pro)

A Pro operator can register an HTTPS address, for example its warehouse management system, to be told about events as they happen: `appointment.confirmed`, `appointment.checked_in`, `appointment.completed`, `appointment.no_show`, `appointment.cancelled` and `payment.captured`.

- Each delivery is a `POST` with a JSON body, plus three headers: `X-BayPulse-Event-Id` (the `appointment_events` ID), `X-BayPulse-Timestamp`, and `X-BayPulse-Signature: sha256=<hex>`. The signature is an HMAC-SHA256 of `timestamp + "." + raw body`, computed with the operator's `webhook_secret`. Including the timestamp lets the receiver reject an old message replayed later.
- Deliveries are BullMQ jobs on the `webhooks-out` queue, each with a 10-second timeout and up to 8 attempts with **exponential backoff** (the wait doubles after each failure: 1 s, 2 s, 4 s and so on up to about 2 minutes). After the last failure the job goes to the **dead-letter queue** (a holding queue for jobs that keep failing, kept for people to inspect and retry), which is visible in Bull Board.
- Delivery is **at-least-once**: a receiver may get the same event twice (for example if it processed the message but its `200` response was lost), so receivers should ignore an `X-BayPulse-Event-Id` they have already handled. This is the same discipline BayPulse itself applies to Razorpay's webhooks, in the opposite direction.

---

## 7. Concurrency, Race-Condition & Failure Scenarios (What We Will Break & Benchmark)

### 7.0 Method: prove the bug first, then the fix

For each scenario we will (1) build or simulate the naive version and show the failure happening, (2) apply the protection, (3) repeat the same attack and check a hard **invariant** (a rule that must always be true, written as a SQL query that must return the expected result), and (4) record latency. Attacks use automated tests (Vitest and Supertest against real PostgreSQL and Redis running in Docker) and, where useful, **autocannon**, a command-line tool that fires many HTTP requests concurrently and reports latency percentiles. **p95** is the time within which 95% of requests finished; **p99** is the same for 99%. They show how slow the worst requests are, which an average hides.

### 7.1 The 50-dispatcher double-booking race

**Setup:** Bhiwandi DC-1, Monday 14 December, 10:00 to 11:00, `REEFER`. Two of the four reefer doors are already booked, so exactly **2** doors are free. 50 booking requests arrive within a few milliseconds, each with its own idempotency key.

**What goes wrong without locks** (naive "check, then insert" under READ COMMITTED, with no exclusion constraint):

| Time | Transaction T1 | Transaction T2 |
|---|---|---|
| 0 ms | `BEGIN`; looks for a free reefer door: **D11 is free** | `BEGIN`; looks for a free reefer door: **D11 is free** |
| 2 ms | Inserts an appointment on D11 | Inserts an appointment on D11 |
| 3 ms | `COMMIT` | `COMMIT` |

Neither transaction can see the other's uncommitted insert, so both pass the check. D11 is now double-booked. With 50 requests, many such pairs happen at once.

**Protection:** the facility row lock makes new bookings at this facility take turns, the door lock protects against concurrent moves, and the `btree_gist` exclusion constraint rejects any overlap that slips through anyway.

**How we attack it:** autocannon with 50 connections and 50 requests in total (`-c 50 -a 50`), using autocannon's `[<id>]` placeholder so every request carries a unique `Idempotency-Key`.

**Expected result:** exactly **2** responses `201 Created`, **48** responses `409 SLOT_UNAVAILABLE`, and this invariant query returns **zero rows**:

```sql
SELECT a1.id, a2.id
FROM   appointments a1
JOIN   appointments a2
       ON  a1.dock_door_id = a2.dock_door_id
       AND a1.id < a2.id
       AND a1.slot && a2.slot
WHERE  a1.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR')
AND    a2.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR');
```

**The trade-off you should be able to explain:** the facility lock means bookings at one facility are processed one after another. If each booking transaction takes about 5 ms, 50 simultaneous requests take about 250 ms to drain, and the slowest request waits the longest. Two alternatives exist:

1. **`SERIALIZABLE` isolation**, the strictest isolation level: PostgreSQL detects the conflicting pattern itself and aborts one of the transactions with error `40001` (`serialization_failure`). The application must then retry, and under heavy contention many transactions abort and retry repeatedly.
2. **A per-day advisory lock** (`pg_advisory_xact_lock` on a number derived from the facility ID and the date): a lock on an arbitrary number instead of a row, so bookings for Monday no longer wait behind bookings for Tuesday. This is the natural upgrade if one facility ever becomes a bottleneck.

**Target metric (to be measured, not assumed):** zero double-bookings across 200 runs of this attack (10,000 attempts), with booking p99 under 100 ms locally.

### 7.2 The Door 2 / Door 7 swap deadlock

**Setup:** appointment A (Sharma Roadways, 10:00 to 11:00 on D2) must move to D7, which is free at 10:00. Appointment B (Konkan Freight Lines, 14:00 to 15:00 on D7) must move to D2, which is free at 14:00. Two gate clerks press **Move** at the same moment. Both moves are valid.

**What goes wrong if each move locks its source door first:**

| Time | T1: move A from D2 to D7 | T2: move B from D7 to D2 |
|---|---|---|
| 0 ms | Locks D2 | Locks D7 |
| 1 ms | Wants D7: **waits for T2** | Wants D2: **waits for T1** |
| 1,000 ms | | PostgreSQL's deadlock detector, which checks after `deadlock_timeout` (1 second by default), aborts one transaction with `ERROR: deadlock detected` (`40P01`) |

A **deadlock** is a cycle of waiting: each transaction holds a lock the other needs, so neither can ever continue. PostgreSQL breaks it by killing one of them, so one clerk waits a second and then sees an error, even though both moves were valid.

**Protection:** every transaction locks door rows in **ascending ID order**, whatever the direction of the move. If D2's ID sorts before D7's, both transactions lock D2 first. T2 simply waits for T1 to finish, then proceeds. A cycle is impossible when everyone takes locks in the same global order (facility, then doors by ascending ID, then appointments). The exact order does not matter, as long as every code path uses the same one. As a safety net, BayPulse retries a transaction up to 3 times, with a small random delay, if it ever receives `40P01` or `40001`.

**How we attack it:** a test runs both moves concurrently with a forced 200 ms pause (`pg_sleep(0.2)`) between their two lock statements, so the bad timing happens every time. Naive order: one move fails with `40P01`. Ascending order: both succeed, in under 500 ms in total.

### 7.3 The check-in versus no-show timer race

**Setup:** slot 10:00, grace 30 minutes, so the deadline is 10:30:00.000. Ravi presses **Check in** at 10:29:59.900; the no-show job fires at 10:30:00.000.

PostgreSQL's `now()` returns the **start time of the current transaction**. Each guard uses it:

- Check-in (T1) started at 10:29:59.900, so `now() <= deadline` is true.
- No-show (T2) started at 10:30:00.000, so `now() >= deadline` is true.

Both time checks pass, so **only the status guard decides**:

| Time | T1: check-in | T2: no-show job |
|---|---|---|
| 10:29:59.900 | `UPDATE ... SET status = 'CHECKED_IN' WHERE status = 'CONFIRMED' ...` locks the row | |
| 10:30:00.000 | | `UPDATE ... SET status = 'NO_SHOW' WHERE status = 'CONFIRMED' ...` **waits** for the row lock |
| 10:30:00.004 | Inserts the `CHECKED_IN` event, `COMMIT` | |
| 10:30:00.005 | | Re-checks its `WHERE` against the committed row, finds `CHECKED_IN`: **0 rows updated**, no event, no fee. The job ends normally. |

If the job had committed first, the check-in would find `NO_SHOW` and return `409` with "This appointment became a no-show at 10:30", and the truck would need a new booking (or a walk-in, if Section 8.5 is approved).

**Duplicates and retries:** BullMQ delivers jobs **at least once**: after a crash, a job that had already finished its work can run again. That is harmless here, because the guard turns a second run into a no-op, and the deterministic job ID stops duplicate timers from being created in the first place.

**How we attack it:** a test runs check-in and the no-show transition concurrently against 1,000 fresh appointments. Invariants: every appointment ends in exactly one of `CHECKED_IN` or `NO_SHOW`; every `NO_SHOW` has exactly one fee journal; no `CHECKED_IN` has any.

### 7.4 The cache invalidation race: before commit versus after commit

**Wrong order: deleting the cache key before the commit**

| Time | Booking transaction T1 | Reader R (another dispatcher loading the grid) |
|---|---|---|
| 0 ms | `BEGIN`; inserts a booking on D11 at 10:00 | |
| 1 ms | Deletes `avail:...:2026-12-14:REEFER` | |
| 2 ms | | Cache miss; reads PostgreSQL. T1 has not committed, so R still sees D11 as free |
| 3 ms | | Writes "2 doors free at 10:00" to the cache, with a 60-second TTL |
| 4 ms | `COMMIT` | |

For up to 60 seconds every dispatcher sees 2 free doors when only 1 exists. Bookings stay correct, because the locks and the exclusion constraint answer `409`, but the grid is wrong and dispatchers lose trust in it.

**Right order: commit, then delete.** Any reader that misses the cache after the delete reads the committed data.

**The race that remains, stated honestly:** a slow reader can read PostgreSQL just **before** the commit and write the cache just **after** the delete. Post-commit deletion makes this window very small but cannot remove it entirely. BayPulse bounds it with the short 60-second TTL, and correctness never depends on the cache. The complete fix at larger scale is **versioned cache keys** (each change increments a version number that is part of the key, so stale entries can never be read again), which we document but do not need.

**How we attack it:** a test hook pauses the reader for 50 ms between reading the database and writing the cache, while a booking commits. With the pre-commit order, the cache holds a stale grid afterwards; with the post-commit order, it does not.

### 7.5 The 25× duplicate webhook replay

**Setup:** a checkout for 44000 paise is `CREATED`. The local simulator sends the **same** correctly signed `payment.captured` body 25 times concurrently (autocannon `-c 25 -a 25`). This imitates Razorpay retrying a webhook because our earlier `200` response was slow or lost.

**Without protection:** 25 journals are posted. The carrier is credited `25 × 44000 = 1100000` paise for one payment of 44000, and the balance becomes `44000 − 1100000 = −1056000` paise. The carrier appears to have a ₹10,560 credit that was never paid.

**Protection:** the `payments` row is locked `FOR UPDATE`; the conditional change `CREATED → CAPTURED` succeeds only once; the unique index on `gateway_payment_id` stops a second capture record; and the journal is posted in the same transaction as the status change.

**Expected result:** 25 responses `200 OK`, exactly 1 `PAYMENT_CAPTURED` event, exactly 1 payment journal, and a final balance of 0:

```sql
SELECT count(*) FROM appointment_events
WHERE  payment_id = $paymentId AND event_type = 'PAYMENT_CAPTURED';   -- must be 1
```

**Additional attacks:**

1. **Tampered body:** change `"amount": 44000` to `4400` but keep the original signature. Expected: `400`, nothing changes.
2. **Re-serialized body:** parse the original JSON and stringify it again with different spacing, keeping the original signature. Expected: `400`. This proves why the raw request bytes must be verified and why `express.raw()` must come before `express.json()`.
3. **Out-of-order delivery:** a `payment.failed` webhook arriving after the capture. Expected: no state change.

### 7.6 Worker, Redis and API pod crash recovery

#### Worker killed in the middle of a PDF job

We run `docker kill` on the worker container while a gate-pass job is running.

- BullMQ gives each running job a **lock** that the worker renews while it works (`lockDuration`, 30 seconds by default). A killed worker stops renewing it, so BullMQ marks the job **stalled** and puts it back in the queue. Another worker picks it up.
- The PDF upload uses the deterministic key `gate-passes/{appointmentId}.pdf`, so the retry overwrites the same file: there is still exactly one gate pass.
- Failing jobs are retried up to 5 times with exponential backoff (2, 4, 8, 16 and 32 seconds). After the last failure the job is copied to the dead-letter queue, where Bull Board shows each attempt and its error, and a platform admin can retry it with one click.

#### Redis stops

We run `docker stop` on the Redis container.

- `/ready` (the **readiness** check, which pings PostgreSQL and Redis) starts returning `503`, so Docker Compose health checks and, later, Kubernetes stop sending traffic to that pod. `/health` (the **liveness** check) keeps returning `200`, because the process itself is fine and restarting it would not bring Redis back. Liveness asks "is this process stuck and in need of a restart?"; readiness asks "can it serve requests right now?".
- Requests that need idempotency or rate limiting **fail closed** (`503`): BayPulse refuses to take a booking or payment it cannot protect against duplicates. Availability reads **fall back** to PostgreSQL, because the cache is optional.
- **The dual-write gap.** A booking that committed in PostgreSQL a moment before Redis failed may have no timers in BullMQ, because writing to two separate systems can never be a single atomic step: one write can succeed while the other fails. This is called the **dual-write problem**. BayPulse closes the gap with a **sweeper**, a repeatable job that runs every 5 minutes, finds `CONFIRMED` appointments whose grace period has already ended, and applies the same guarded no-show transition. Because that transition is guarded, running both the timer and the sweeper is harmless. The textbook alternative, the **transactional outbox** (writing pending jobs into a database table in the same transaction and relaying them to the queue afterwards), would need a 12th table, so we document it as the scale-up option.

#### API pod killed in the middle of a request

- **Hard kill (`SIGKILL`) during a booking transaction:** the database connection drops, and PostgreSQL automatically rolls back the uncommitted transaction, so nothing is saved. The idempotency claim stays `IN_FLIGHT` until its 60-second expiry. A client retry within that time receives `409 REQUEST_IN_PROGRESS` with `Retry-After`; after it, the retry runs normally.
- **Graceful stop (`SIGTERM`, which Kubernetes sends during deploys and scale-downs):** the pod starts returning `503` from `/ready`, stops accepting new connections, sends each open SSE stream a `retry: 3000` hint and closes it (so browsers reconnect to another pod about 3 seconds later), waits up to 25 seconds for in-flight requests to finish, lets BullMQ workers finish their current job, closes the Prisma and Redis connections, and exits with code 0.
- **PostgreSQL restart:** in-flight requests fail with `503`, the connection pool reconnects automatically, and idempotency keys make client retries safe.

### 7.7 Benchmark results table (filled in during the build)

These rows are filled with real measurements from `bench/` and published in the project `README.md`.

| Scenario | Requests | Concurrency | `2xx` | `409` / rejected | p95 | p99 | Invariant |
|---|---|---|---|---|---|---|---|
| 7.1 Double-booking race | 50 per run, 200 runs | 50 | 2 per run | 48 per run | (measured) | (measured) | Zero overlapping active appointments |
| 7.2 Door swap | 2 per run, 100 runs | 2 | 2 per run | 0 | (measured) | (measured) | Zero `40P01` errors with ordered locks |
| 7.3 Check-in vs no-show | 2,000 | 2 per appointment | 1 per appointment | 1 per appointment | (measured) | (measured) | One final status and at most one fee per appointment |
| 7.5 Webhook replay | 25 per run, 100 runs | 25 | 25 (no-ops after the first) | 0 | (measured) | (measured) | Exactly one capture journal per payment |
| Availability grid, cache hit vs miss | 10,000 | 50 | 10,000 | 0 | (measured) | (measured) | Cache hit p95 much lower than miss p95 |

---

## 8. Design Options & Decisions

Each decision below lists the options that were evaluated, with option **A** as the one this document assumes. The approved choices are recorded in Section 8.7. None of them changes the 11-table count.

### 8.1 Detention rounding rule

How excess dwell minutes become billable blocks. Example: 52 excess minutes, `detention_block_paise = 20000`.

| Option | Rule | Result for 52 minutes | Effect on the build |
|---|---|---|---|
| **A (default)** | Bill completed 15-minute blocks only: `floor(52 / 15) = 3` | 60000 paise (₹600) | None: the current formula |
| B | Bill every started block: `ceil(52 / 15) = 4`, computed in integers as `(52 + 14) div 15` | 80000 paise (₹800) | One line of code |
| C | Bill per minute | Needs a per-minute rate column, because 20000 ÷ 15 is not a whole number of paise; at 1334 paise per minute: `52 × 1334 = 69368` paise (₹693.68) | One column's meaning changes, plus the formula |

**Recommendation: A.** Whole increments are standard practice in detention contracts, and the rule is easy to explain to both sides.

### 8.2 When the free-time clock starts for early trucks

Example: slot 10:00, check-in 09:52, departure 12:52, free time 120 minutes.

| Option | Clock starts at | Billable dwell | Detention |
|---|---|---|---|
| **A (default)** | The later of check-in and slot start: 10:00 | 172 minutes, 3 blocks | 60000 paise (₹600) |
| B | Always at check-in: 09:52 | 180 minutes, 4 blocks | 80000 paise (₹800) |

**Recommendation: A.** A truck that chooses to arrive early is waiting by its own choice, and the warehouse is not responsible for that time. Late trucks start the clock at check-in under both options.

### 8.3 Door assignment mode

| Option | How a door is chosen | What the Section 7.1 race demonstrates |
|---|---|---|
| **A (default)** | The dispatcher picks a time and a door type; BayPulse assigns the first free door of that type | Capacity of N: with 2 free doors, exactly 2 of 50 requests succeed |
| B | The dispatcher clicks a specific door cell on a door-by-door grid | Capacity of 1: exactly 1 of 50 requests succeeds. Carriers see the door layout (still never other carriers' names). |

**Recommendation: A.** It matches how real dock scheduling works (carriers care about the time, not the door number), keeps door control with the operator, and makes a richer concurrency demonstration.

### 8.4 Who decides a carrier's rate limit

| Option | Rule | Redis keys |
|---|---|---|
| **A (default)** | On routes about one facility, the facility's operator's plan decides: 60 requests per minute at Free operators, 600 at Pro operators. Other carrier routes get 60. | `rl:{carrierOrgId}:{operatorOrgId}` and `rl:{carrierOrgId}` |
| B | Every organization is limited only by its own plan. Carriers have no plan, so they are always limited to 60. | `rl:{organizationId}` |

**Recommendation: A.** It makes the per-carrier limiter genuinely tiered, gives operators a concrete reason to upgrade (their carriers' systems can poll availability ten times faster), and follows the rule that the paying customer decides limits. B is simpler if you prefer one key per organization.

### 8.5 Optional feature: walk-in (work-in) appointments

**What it is:** a truck arrives with no booking, or after its appointment has already become a no-show. The gate clerk selects the carrier (it must already have a BayPulse organization), the door type and the number of slots. BayPulse then creates an appointment that starts at the current slot boundary and is immediately `CHECKED_IN`. Example: a truck arrives at 10:47, so the walk-in occupies a free door from 10:30, the start of the current slot. Both the `CONFIRMED` and `CHECKED_IN` events are written in one transaction.

- **Rules:** it uses exactly the same lock path, daily cap and exclusion constraint as a normal booking, so walk-ins can never collide with booked trucks. The free-time clock starts at check-in. Walk-ins are excluded from On-Time %, because they were never due at any particular time.
- **Cost:** about 1 day; no new table; one new action for `GATE_CLERK` and `OPERATOR_ADMIN` in the RBAC matrix.
- **Recommendation: include it.** It is realistic (every gate handles unscheduled trucks), and it shows the booking engine's locks protecting a second entry point.

### 8.6 Parked for later (outside the current scope)

These are natural extensions once the core works. Each is parked because it would add a table beyond our 11-table limit or widen the scope too far.

| Idea | What it adds | Why it is parked |
|---|---|---|
| **Carrier scorecards and priority booking** | A nightly job calculates each carrier's On-Time % and no-show rate per operator over 90 days. Carriers above 95% on time get 7 extra days of booking horizon. | No new table is needed (computed and cached), so this is the easiest to add after the core. Parked only to protect the timeline. |
| Recurring standing appointments | "Every Monday at 10:00 on a reefer door" | Needs a recurrence-rules table (a 12th table) |
| Waitlist auto-fill | When a slot frees up, offer it to the first waiting carrier | Needs a waitlist table |
| Drop trailers | Trailers left in the yard without a driver, with yard-spot tracking | A different operating model with its own states |
| Gate clerks limited to one facility | Per-facility staff access | Needs a user-to-facility link table |
| Paying out carrier credits | Sending money to carriers instead of carrying the credit forward | Needs payout APIs and the related compliance work |
| GST tax invoices | Legally formatted tax documents | Regulatory detail outside the product scope |

### 8.7 Approved Specification Decisions

| Decision | Approved choice |
|---|---|
| 8.1 Detention rounding | **A**: bill completed 15-minute blocks only |
| 8.2 Free-time clock start | **A**: the later of check-in and slot start |
| 8.3 Door assignment | **A**: dispatcher picks time and door type; BayPulse assigns the first free door |
| 8.4 Carrier rate limit | **A**: the facility operator's plan decides on facility routes |
| 8.5 Walk-in appointments | **Included** |

The full locked specification that implements these decisions is `docs/02_SYSTEM_ARCHITECTURE.md`.
