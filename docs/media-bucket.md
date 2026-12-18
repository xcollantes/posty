# Media bucket for Instagram, Threads, Facebook video and Google

Instagram, Threads, Facebook video and Google Business Profile don't accept
uploads: Meta or Google downloads each file from a URL you give it. Posty's
host isn't public, so at publish time the worker copies the file to a private
Google Cloud Storage bucket and hands over a signed URL that expires after an
hour. A lifecycle rule deletes the copies after a day.

Skip this page if you don't post to those four. Facebook photos are
uploaded directly and don't need it. Each workspace has its own bucket and
key, so each company's files stay in its own Google Cloud project.

You need a Google Cloud project and the
[`gcloud` CLI](https://cloud.google.com/sdk/docs/install), signed in with
`gcloud auth login`.

## 1. Create the bucket and a key

Run this anywhere `gcloud` works. Set `PROJECT` to your project ID.

```bash
PROJECT=my-project
BUCKET=posty-media-$(openssl rand -hex 4)
SA=posty-media@$PROJECT.iam.gserviceaccount.com

# A private bucket that deletes files after one day
gcloud storage buckets create gs://$BUCKET --project=$PROJECT \
  --location=us-west1 --uniform-bucket-level-access \
  --public-access-prevention
echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1}}]}' \
  > lifecycle.json
gcloud storage buckets update gs://$BUCKET --lifecycle-file=lifecycle.json

# A service account that can only touch this bucket
gcloud iam service-accounts create posty-media --project=$PROJECT
gcloud storage buckets add-iam-policy-binding gs://$BUCKET \
  --member=serviceAccount:$SA --role=roles/storage.objectAdmin

# Its key, to paste into Posty
gcloud iam service-accounts keys create gcs-key.json --iam-account=$SA

echo "Bucket: $BUCKET"
```

## 2. Tell Posty

1. In Posty, switch to the workspace that will post, open **Accounts** and
   find the **Media bucket** card. Open **Add app credentials**.
2. Paste the bucket name printed above, and the whole contents of
   `gcs-key.json`, then click **Save**. Posty asks for your passkey first.
   It keeps only the key's email and private key, encrypted with the
   workspace's key, and never shows them again.
3. Delete `gcs-key.json`: `rm gcs-key.json`.

Repeat with another bucket and key for each workspace that posts media to
them. A workspace without one hands over `PUBLIC_MEDIA_URL` links instead.

## 3. Check it

1. Publish a post with an image to Instagram.
   `docker compose logs worker` shows `published` and the post's URL.
2. `gcloud storage ls gs://$BUCKET` lists the copied file.
3. Its plain URL, `https://storage.googleapis.com/<bucket>/<file>`, returns
   **403**. Only the signed URL works, and only for an hour.
