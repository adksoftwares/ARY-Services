# ARY Services commission policy

## Who pays

- The customer pays the provider or driver directly in cash.
- ARY does not add a separate customer platform fee.
- The service provider pays commission on service bookings and grocery/shop orders. A driver is the service partner for ride and parcel jobs.
- Commission is calculated against the agreed service/order amount and stored on the transaction so later rate changes do not rewrite historical bookings.

## Rates

| Service | Launch offer (first 3 months) | Standard rate |
| --- | ---: | ---: |
| Home services | 8% | 10% |
| Beauty & personal care | 10% | 12% |
| Grocery / shop orders | 5% | 8% |
| Food delivery | 8% | 10% |
| Ride service | 8% | 10% |
| Online services | 10% | 12% |
| Parcel delivery | 8% | 10% |

## Launch period

- The three-month launch offer starts on the first priced transaction that requires commission.
- Its start and end timestamps are persisted in the `ary_commission_policy` store, so application restarts do not reset the campaign.
- After the end timestamp, new transactions use standard rates. Existing transactions retain their saved rate.
- Viewing the Admin commission policy does not start the launch campaign.

## Cash reconciliation

- Provider bookings, grocery orders, rides and parcel jobs store their applicable commission rate and calculated amount.
- Once cash is confirmed, the transaction records the commission payable to ARY.
- The Admin cash reconciliation screen reports the commission due; it does not itself collect or settle that amount. A separate commission-payment collection workflow is still required before production revenue collection can be considered complete.

## Notes

- Commission is rounded to the nearest whole LKR.
- Free/zero-value grocery orders do not start the launch campaign.
- Existing records created before this policy retain their historical commission values; missing historical rates are not silently rewritten.
## Commission remittance workflow

1. A provider or driver completes a cash-paid service and the system records the commission due against that partner.
2. The partner opens the Wallet / Earnings area, checks the available commission balance, transfers the amount to ARY's configured bank account, then submits the amount and bank transfer reference.
3. The submitted amount is reserved as pending so the partner cannot submit the same outstanding amount again.
4. Super Admin checks the actual bank statement and transfer reference in Admin → Finance / Payouts, then selects **Verify bank credit**. Only this Admin action marks the remittance paid. Rejected requests release the reserved amount.
5. Each request records its submitter, bank reference, amount, status and Admin verification/rejection details in the persistent ary_commission_settlements store.

### Required production configuration

Set these Railway/server environment variables using ARY's real bank details before enabling partner remittances:

- `ARY_COMMISSION_BANK_NAME`
- `ARY_COMMISSION_ACCOUNT_NAME`
- `ARY_COMMISSION_ACCOUNT_NUMBER`
- `ARY_COMMISSION_BANK_BRANCH` (optional)

Do not put real bank details in source control or this example file. Until the first three settings are configured, the partner form will display a warning and will not allow a transfer reference to be submitted. This workflow records and reconciles manual bank transfers; it does not initiate transfers or connect to a bank API.
