// Serverless proxy for TN e-District Department Portal (https://tnedistrict.tn.gov.in/tneda/)
// Supports login (rpt_mahalakshmi), 6-month Pending CGM-101 list, and View Application detail extraction

const https = require('https');
const crypto = require('crypto');

const DEFAULT_USER = 'rpt_mahalakshmi';
const DEFAULT_PASS = 'Lakshmi@123';
const BASE_URL = 'https://tnedistrict.tn.gov.in';

function md5(s) {
  return crypto.createHash('md5').update(String(s || '')).digest('hex');
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '));
}

class EdistSession {
  constructor(cookieString = '') {
    this.cookies = {};
    if (cookieString) {
      cookieString.split(';').forEach(part => {
        const eq = part.indexOf('=');
        if (eq > 0) {
          this.cookies[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
        }
      });
    }
  }

  updateCookies(headers) {
    const sc = headers['set-cookie'] || [];
    for (const c of sc) {
      const part = c.split(';')[0];
      const eq = part.indexOf('=');
      if (eq > 0) {
        this.cookies[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
      }
    }
  }

  cookieHeader() {
    return Object.entries(this.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  req(url, opts = {}, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        ...(opts.headers || {})
      };
      const ch = this.cookieHeader();
      if (ch) headers['Cookie'] = ch;

      const req = https.request(
        {
          hostname: u.hostname,
          port: u.port || 443,
          path: u.pathname + u.search,
          method: opts.method || 'GET',
          headers,
          timeout: timeoutMs
        },
        (res) => {
          this.updateCookies(res.headers);
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('TN e-District request timed out'));
      });
      req.on('error', reject);
      if (opts.body) req.write(opts.body);
      req.end();
    });
  }
}

async function performSingleLogin(session, user, pass) {
  const loginUrl = `${BASE_URL}/tneda/DepartLogin.xhtml`;
  const r1 = await session.req(loginUrl);
  if (r1.status !== 200) {
    throw new Error(`DepartLogin returned HTTP ${r1.status}`);
  }

  let vs1 = (r1.body.match(/id="javax\.faces\.ViewState"[^>]*value="([^"]+)"/) || [])[1] || '';
  const seq = (r1.body.match(/id="lgForm2:sequence"[^>]*value="([^"]+)"/) || [])[1] || '';
  if (!vs1) throw new Error('Could not parse ViewState from DepartLogin.xhtml');

  // Fire valueChange on username field (matches JSF RichFaces browser flow)
  const vcParams = new URLSearchParams({
    'lgForm2:user1': user,
    'lgForm2:sequence': seq,
    'lgForm2:pwperiodid': '0',
    'lgForm2_SUBMIT': '1',
    'javax.faces.ViewState': vs1,
    'javax.faces.behavior.event': 'valueChange',
    'javax.faces.partial.event': 'change',
    'javax.faces.source': 'lgForm2:user1',
    'javax.faces.partial.ajax': 'true',
    'javax.faces.partial.execute': 'lgForm2:user1',
    'lgForm2': 'lgForm2'
  });

  const rVc = await session.req(loginUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'Faces-Request': 'partial/ajax',
      'Referer': loginUrl
    },
    body: vcParams.toString()
  });

  const vsVc = (rVc.body.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[([^\]]+)\]\]><\/update>/) || [])[1];
  if (vsVc) vs1 = vsVc;

  const hashed = md5(md5(pass) + md5(seq));
  const params = new URLSearchParams({
    'lgForm2:user1': user,
    'lgForm2:password1': hashed,
    'lgForm2:usertype1': '2',
    'lgForm2:captchaId': '',
    'lgForm2:sequence': '',
    'lgForm2:pwperiodid': '0',
    'lgForm2_SUBMIT': '1',
    'javax.faces.ViewState': vs1,
    'javax.faces.behavior.event': 'action',
    'javax.faces.partial.event': 'action',
    'javax.faces.source': 'lgForm2:deplogin',
    'javax.faces.partial.ajax': 'true',
    'javax.faces.partial.execute': 'lgForm2:user1 lgForm2:password1 lgForm2:usertype1 lgForm2:captchaId lgForm2:sequence lgForm2:pwperiodid lgForm2:deplogin',
    'javax.faces.partial.render': 'lgForm2:msgs1 lgForm2:user1 lgForm2:password1 lgForm2:panel lgForm2:captchaId lgForm2:sequence lgForm2:pwperiodid',
    'lgForm2': 'lgForm2'
  });

  const r2 = await session.req(loginUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'Faces-Request': 'partial/ajax',
      'Referer': loginUrl
    },
    body: params.toString()
  });

  const redirMatch = r2.body.match(/<redirect url="([^"]*)"/);
  const redir = redirMatch ? redirMatch[1] : '';
  if (!redir) {
    const errTxt = stripTags(r2.body);
    throw new Error(errTxt || 'Login failed — please check TN e-District username/password');
  }
  return redir;
}

async function loginToEdistrict(session, user, pass) {
  let redir = await performSingleLogin(session, user, pass);

  // If another session was active, close it and login again
  if (redir.includes('sessionlogOut')) {
    const logoutPageUrl = `${BASE_URL}/tneda/${redir}`;
    const r3 = await session.req(logoutPageUrl);
    const vs3 = (r3.body.match(/id="javax\.faces\.ViewState"[^>]*value="([^"]+)"/) || [])[1] || '';
    const linkId = (r3.body.match(/id="(LogoutForm:[^"]+)"/) || [])[1] || '';
    if (linkId && vs3) {
      const p3 = new URLSearchParams({
        'LogoutForm_SUBMIT': '1',
        'javax.faces.ViewState': vs3,
        'javax.faces.behavior.event': 'action',
        'javax.faces.partial.event': 'action',
        'javax.faces.source': linkId,
        'javax.faces.partial.ajax': 'true',
        'javax.faces.partial.execute': 'LogoutForm',
        'LogoutForm': 'LogoutForm'
      });
      await session.req(`${BASE_URL}/tneda/sessionlogOut.xhtml`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'Faces-Request': 'partial/ajax',
          'Referer': logoutPageUrl
        },
        body: p3.toString()
      });
    }
    redir = await performSingleLogin(session, user, pass);
  }

  return redir;
}

function getInputValue(html, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = html.match(new RegExp(`<input[^>]*id="${escapedId}"[^>]*>`, 'i'));
  if (!m) return '';
  const vm = m[0].match(/value="([^"]*)"/i);
  return vm ? decodeHtmlEntities(vm[1]) : '';
}

function getSelectValue(html, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = html.match(new RegExp(`<select[^>]*id="${escapedId}"[^>]*>([\\s\\S]*?)<\\/select>`, 'i'));
  if (!m) return '';
  const opt = m[1].match(/<option[^>]*selected[^>]*>([^<]*)<\/option>/i);
  if (!opt) return '';
  const val = decodeHtmlEntities(opt[1]);
  return val === 'S E L E C T' ? '' : val;
}

function formatDDMMYYYY(d) {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function getDefaultDates() {
  const now = new Date();
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate());
  return {
    fromDate: formatDDMMYYYY(sixMonthsAgo),
    toDate: formatDDMMYYYY(now)
  };
}

async function fetchCgm101List(session, fromDate, toDate) {
  const actUrl = `${BASE_URL}/tneda/common/activity.xhtml?faces-redirect=true`;
  const rAct = await session.req(actUrl);

  const vsAct = (rAct.body.match(/id="javax\.faces\.ViewState"[^>]*value="([^"]+)"/) || [])[1] || '';
  const searchBtnMatch = rAct.body.match(/<input[^>]*value="Search"[^>]*>/i);
  const searchBtnId = searchBtnMatch ? (searchBtnMatch[0].match(/id="([^"]+)"/) || [])[1] : '';

  const [, fMm, fYyyy] = fromDate.split('/');
  const [, tMm, tYyyy] = toDate.split('/');

  let htmlToParse = rAct.body;

  if (searchBtnId && vsAct) {
    const sParams = new URLSearchParams({
      'actformId:fromDateInputDate': fromDate,
      'actformId:fromDateInputCurrentDate': `${fMm}/${fYyyy}`,
      'actformId:toDateInputDate': toDate,
      'actformId:toDateInputCurrentDate': `${tMm}/${tYyyy}`,
      'actformId_SUBMIT': '1',
      'javax.faces.ViewState': vsAct,
      'javax.faces.behavior.event': 'action',
      'javax.faces.partial.event': 'action',
      'javax.faces.source': searchBtnId,
      'javax.faces.partial.ajax': 'true',
      'javax.faces.partial.execute': '@all',
      'actformId': 'actformId'
    });

    await session.req(`${BASE_URL}/tneda/common/activity.xhtml`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Faces-Request': 'partial/ajax',
        'Referer': actUrl
      },
      body: sParams.toString()
    });

    // Re-GET activity.xhtml so the filtered collapsible subtable rows are rendered in full
    const rActAfter = await session.req(`${BASE_URL}/tneda/common/activity.xhtml`, {
      headers: { 'Referer': actUrl }
    });
    htmlToParse = rActAfter.body;
  }

  // Extract logged-in user display name
  const userNameMatch = htmlToParse.match(/User Name:\s*([^<\n]+)/i);
  const officialName = userNameMatch ? decodeHtmlEntities(userNameMatch[1]) : 'Mahalakshmi E';

  // Extract CGM-101 section
  const cgmSectionMatch = htmlToParse.match(/CGM-101[\s\S]*?<tbody id="actformId:inboxTable:\d+:sbtbl:c"[\s\S]*?<\/tbody>/i);
  const cgmHtml = cgmSectionMatch ? cgmSectionMatch[0] : '';

  const totalMatch = htmlToParse.match(/CGM-101[^<]*total applications:\s*(\d+)/i);
  const reportedTotal = totalMatch ? parseInt(totalMatch[1], 10) : 0;

  const rowMatches = [...cgmHtml.matchAll(/<tr id="actformId:inboxTable:\d+:sbtbl:\d+:b"[\s\S]*?<\/tr>/gi)];
  const applications = rowMatches.map((m, idx) => {
    const rowHtml = m[0];
    const tds = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(td => stripTags(td[1]));
    const appNoInput = (rowHtml.match(/value="(TN-[^"]+)"/) || [])[1] || '';
    const hrefMatch = rowHtml.match(/href="(\/tneda\/common\/viewPermissionForClayOrSiltRemovalApp\.xhtml\?par=[^"]+)"/i);

    return {
      sno: idx + 1,
      appNo: appNoInput || tds[1] || '',
      applicantName: tds[2] || '',
      initiator: tds[3] || '',
      dateOfApplication: tds[4] || '',
      sender: tds[5] || '',
      status: tds[6] || 'Pending',
      href: hrefMatch ? hrefMatch[1].replace(/&amp;/g, '&') : ''
    };
  }).filter(a => a.appNo);

  return {
    officialName,
    reportedTotal,
    applications
  };
}

async function fetchCgm101Detail(session, appNo) {
  const viewUrl = `${BASE_URL}/tneda/common/ViewPermissionForClayOrSiltRemoval.xhtml?appnum=${encodeURIComponent(appNo)}`;
  const r = await session.req(viewUrl, {
    headers: { 'Referer': `${BASE_URL}/tneda/common/activity.xhtml` }
  });

  if (r.status !== 200 || r.body.includes('DepartLogin') || !r.body.includes('removalofclayorsilt')) {
    throw new Error(`Session expired or unable to load application ${appNo}`);
  }

  const html = r.body;

  const appellation = getSelectValue(html, 'removalofclayorsilt:appellationId');
  const name = getInputValue(html, 'removalofclayorsilt:appNameId');
  const nameTamil = getInputValue(html, 'removalofclayorsilt:appNameTmId');
  const relationship = getSelectValue(html, 'removalofclayorsilt:relationshipId');
  const fatherName = getInputValue(html, 'removalofclayorsilt:fatherId');
  const fatherNameTamil = getInputValue(html, 'removalofclayorsilt:fatherTmId');

  const building = getInputValue(html, 'removalofclayorsilt:cBuildingId');
  const street = getInputValue(html, 'removalofclayorsilt:cStreetId');
  const cVillage = getSelectValue(html, 'removalofclayorsilt:cRvId');
  const cTaluk = getSelectValue(html, 'removalofclayorsilt:cTalukId');
  const cDistrict = getSelectValue(html, 'removalofclayorsilt:cDistrictId');
  const pincode = getInputValue(html, 'removalofclayorsilt:cPincodeId');

  const addrParts = [building, street, cVillage, cTaluk, cDistrict].filter(Boolean);
  const address = addrParts.join(', ') + (pincode ? ` - ${pincode}` : '');

  const mobile = getInputValue(html, 'removalofclayorsilt:mobileId');

  const landDistrict = getSelectValue(html, 'removalofclayorsilt:landDistrictId');
  const landTaluk = getSelectValue(html, 'removalofclayorsilt:landTalukId');
  const revenueVillageLand = getSelectValue(html, 'removalofclayorsilt:landRvId');
  const totalLandHectre = getInputValue(html, 'removalofclayorsilt:totalLandHectre');
  const purpose = getSelectValue(html, 'removalofclayorsilt:purposeOfApplyingId');

  const tankTaluk = getSelectValue(html, 'removalofclayorsilt:lrTalukId');
  const tankVillage = getSelectValue(html, 'removalofclayorsilt:lrVillageId');
  const tankName = getInputValue(html, 'removalofclayorsilt:tankNameId');
  const tankSurveyNo = getInputValue(html, 'removalofclayorsilt:surveyId');
  const avlQuantity = getInputValue(html, 'removalofclayorsilt:avlQuantityId');
  const reqQuantity = getInputValue(html, 'removalofclayorsilt:quantityOfSiltOrClay');

  const tankDetails = [tankVillage, tankName].filter(Boolean).join(' / ');

  return {
    appNo,
    appellation,
    name,
    nameTamil,
    relationship,
    fatherName,
    fatherNameTamil,
    address,
    mobile,
    landDistrict,
    landTaluk,
    revenueVillageLand,
    totalLandHectre,
    purpose,
    tankTaluk,
    tankVillage,
    tankName,
    tankSurveyNo,
    avlQuantity,
    reqQuantity,
    tankDetails
  };
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const params = { ...(req.query || {}), ...(req.body || {}) };
  const action = params.action || params.mode || 'list';
  const username = params.username || DEFAULT_USER;
  const password = params.password || DEFAULT_PASS;

  try {
    // 1. LIST PENDING CGM-101 APPLICATIONS (with date filter)
    if (action === 'list') {
      const defaults = getDefaultDates();
      const fromDate = params.fromDate || defaults.fromDate;
      const toDate = params.toDate || defaults.toDate;

      const session = new EdistSession();
      await loginToEdistrict(session, username, password);
      const result = await fetchCgm101List(session, fromDate, toDate);

      return res.status(200).json({
        success: true,
        fromDate,
        toDate,
        officialName: result.officialName,
        reportedTotal: result.reportedTotal,
        totalCount: result.applications.length,
        cookies: session.cookieHeader(),
        applications: result.applications
      });
    }

    // 2. FETCH DETAILS FOR ONE OR A BATCH OF APPLICATION NUMBERS
    if (action === 'details') {
      let appNos = [];
      if (Array.isArray(params.appNos)) {
        appNos = params.appNos;
      } else if (typeof params.appNos === 'string') {
        appNos = params.appNos.split(',').map(s => s.trim()).filter(Boolean);
      } else if (params.appNo) {
        appNos = [String(params.appNo).trim()];
      }

      if (!appNos.length) {
        return res.status(400).json({ success: false, error: 'appNo or appNos is required' });
      }

      const session = new EdistSession(params.cookies || '');
      if (!params.cookies) {
        await loginToEdistrict(session, username, password);
      }

      const details = [];
      const errors = [];

      for (const appNo of appNos) {
        try {
          const d = await fetchCgm101Detail(session, appNo);
          details.push(d);
        } catch (err) {
          // Retry once with fresh login if session expired
          if (err.message && err.message.includes('Session expired')) {
            try {
              await loginToEdistrict(session, username, password);
              const d = await fetchCgm101Detail(session, appNo);
              details.push(d);
              continue;
            } catch (retryErr) {
              errors.push({ appNo, error: retryErr.message });
              continue;
            }
          }
          errors.push({ appNo, error: err.message });
        }
      }

      return res.status(200).json({
        success: true,
        cookies: session.cookieHeader(),
        details,
        errors
      });
    }

    return res.status(400).json({ success: false, error: `Unknown action: ${action}` });
  } catch (err) {
    console.error('edistrict API error:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'TN e-District request failed'
    });
  }
};
