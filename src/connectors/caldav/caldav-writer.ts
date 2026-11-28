import { davRequest } from "../../net/dav-request";

export interface CalDavWriterConfig {
  user: string;
  pass: string;
}

export interface PutResult {
  status: number;
  etag?: string;
  text?: string;
}

export class CalDavWriter {
  constructor(private cfg: CalDavWriterConfig) {}

  async putEvent(url: string, ics: string, ifMatch?: string): Promise<PutResult> {
    const res = await davRequest({
      url,
      method: "PUT",
      user: this.cfg.user,
      pass: this.cfg.pass,
      contentType: "text/calendar; charset=utf-8",
      body: ics,
      ifMatch,
    });
    return { status: res.status, etag: res.etag, text: res.text };
  }

  async deleteEvent(url: string, ifMatch: string): Promise<{ status: number }> {
    const res = await davRequest({ url, method: "DELETE", user: this.cfg.user, pass: this.cfg.pass, ifMatch });
    return { status: res.status };
  }

  /** WebDAV MOVE into another calendar collection. iCloud assigns a new etag on MOVE and may not
   *  return it, so a successful MOVE without an ETag header is followed by a GET to read it. */
  async moveEvent(url: string, destination: string, ifMatch: string): Promise<{ status: number; etag?: string }> {
    const { user, pass } = this.cfg;
    const res = await davRequest({ url, method: "MOVE", destination, overwrite: "F", ifMatch, user, pass });
    if (res.status < 200 || res.status >= 300) return { status: res.status };
    if (res.etag) return { status: res.status, etag: res.etag };
    try {
      const got = await davRequest({ url: destination, method: "GET", user, pass });
      if (got.status >= 200 && got.status < 300 && got.etag) return { status: res.status, etag: got.etag };
    } catch (e) {
      // the move already succeeded; a missing etag only costs one extra pull next round
      console.warn(`[ogenda] etag lookup after MOVE failed for ${destination}`, e);
    }
    return { status: res.status };
  }
}
