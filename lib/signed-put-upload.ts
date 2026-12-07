/**
 * Upload een bestand rechtstreeks naar een Supabase signed upload URL (één PUT),
 * met voortgang. Vervangt de TUS-upload: die weigert Supabase met
 * "Invalid Compact JWS" sinds het project op nieuwe JWT-sleutels draait, terwijl
 * de gewone signed PUT met hetzelfde token wél werkt (getest tot 80 MB).
 */
export function putSignedUpload(url: string, file: Blob, onProgress?: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("content-type", "application/pdf");
    xhr.setRequestHeader("cache-control", "max-age=3600");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let msg = "";
      try {
        msg = JSON.parse(xhr.responseText)?.message ?? "";
      } catch {
        /* geen JSON */
      }
      reject(new Error(`Upload mislukt (${xhr.status})${msg ? `: ${msg}` : ""}.`));
    };
    xhr.onerror = () => reject(new Error("Upload mislukt: geen verbinding met de opslag."));
    xhr.send(file);
  });
}
