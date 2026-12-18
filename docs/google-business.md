# Connecting Google Business Profile

Posty publishes updates to your business on Google Search and Maps: text, a
photo and a button, through a Google Cloud project that you own.

Google has to approve your project first, so start with step 2. Until then
you can't connect.

You can use the same Google Cloud project as [YouTube](youtube.md) and the
[media bucket](media-bucket.md).

## Before you start

Google asks for:

- a Business Profile that has been verified and active for 60 days or more
- a website for the business, listed on that profile
- a request sent from an email that is an owner or manager of the profile

To post photos, also set up the [media bucket](media-bucket.md): Google
downloads each photo from a URL.

## 1. Create a project

[Create a project](https://console.cloud.google.com/projectcreate), or pick
one you have. Note its **project number**, on the project's dashboard.

## 2. Ask Google for access

1. Open Google's
   [API contact form](https://support.google.com/business/contact/api_default)
   and choose **Application for Basic API Access**.
2. Enter the project number and send it. Google emails you after its review.

To check, open the quotas of any Business Profile API in the Cloud console:
0 requests per minute means not approved yet, and 300 means approved.

## 3. Turn on the APIs

Once approved, search the
[API library](https://console.cloud.google.com/apis/library) and click
**Enable** on each of these:

- **Google My Business API** (listed only after approval)
- **My Business Account Management API**
- **My Business Business Information API**

## 4. Set up the consent screen and OAuth client

If you did this for YouTube in the same project, open that client, add the
redirect URI below to it, and reuse its ID and secret.

1. Follow steps 2 and 3 of the [YouTube guide](youtube.md). Don't skip
   **Publish app**: in **Testing**, the connection expires after 7 days.
2. Use this redirect URI, from the Google Business Profile card on Posty's
   Accounts page:

   ```
   https://posty.<your-tailnet>.ts.net/api/connect/googlebusiness/callback
   ```

3. In Posty, open **Accounts**, then **Add app credentials** in the Google
   Business Profile card. Paste the **Client ID** and **Client secret** and
   click **Save**.

## 5. Connect and test

1. Click **Connect** in the card and choose the Google account that manages
   the profile.
2. At **Google hasn't verified this app**, click **Advanced**, then **Go to
   Posty (unsafe)**. It's your own app.
3. Posty adds every location the account manages. Branches with the same name
   show their street address.
4. Publish a short post and open its link.

Posty asks for `business.manage`, the only permission Google offers for this.

## Limits

- Text can be 1,500 characters, with one photo. Posty converts photos to JPEG
  and shrinks them to 5 MB. Each side must be at least 250 pixels.
- A button needs a link, except **Call now**, which uses the profile's phone
  number.
- Google checks each post. If it's still checking when Posty sends one, Posty
  says so on the post.
- Events, offers and videos aren't supported.
- Analytics has no numbers: Google turned off post insights in 2023.

## Troubleshooting

- **Google refused** when connecting: the project isn't approved yet, or an
  API from step 3 is off.
- **403** with a Google Workspace account: an admin has to turn on Google
  Business Profile for the account.
- **`redirect_uri_mismatch`**: copy the redirect URI from the Accounts page
  again.
