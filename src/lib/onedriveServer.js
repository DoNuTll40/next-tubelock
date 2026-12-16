import { MAX_LANES } from './uploadConcurrency.mjs';
/**
 * Server-side Microsoft Graph OneDrive Service
 * Authenticates via Azure Client Secret (No User Login Required!)
 */
import { classifyResolution, detectCodec } from './videoUtils';

function getEnvConfig() {
  const tenantId = (process.env.AZURE_TENANT_ID || process.env.NEXT_AZURE_TENANT_ID || '').replace(/['"]/g, '').trim();
  const clientId = (process.env.AZURE_CLIENT_ID || process.env.NEXT_AZURE_CLIENT_ID || '').replace(/['"]/g, '').trim();
  const clientSecret = (process.env.AZURE_CLIENT_SECRET || process.env.NEXT_AZURE_CLIENT_SECRET || '').replace(/['"]/g, '').trim();
  const driveId = (process.env.ONEDRIVE_DRIVE_ID || process.env.NEXT_ONEDRIVE_DRIVE_ID || '').replace(/['"]/g, '').trim();
  let userId = (process.env.ONEDRIVE_USER_ID || process.env.NEXT_ONEDRIVE_USER_ID || '').replace(/['"]/g, '').trim();
  userId = userId.replace('@donuttll40.', '@donutll40.');

  return { tenantId, clientId, clientSecret, userId, driveId };
}

const graphState =
  globalThis.__tubelock_graph_state ||
  (globalThis.__tubelock_graph_state = {
    cachedToken: null,
    tokenExpiresAt: 0,
    inFlightTokenPromise: null,
    cachedDriveId: null,
    inFlightDriveIdPromise: null,
  });

/**
 * Get Microsoft Graph Access Token using OAuth 2.0 Client Credentials Grant
 * Supports forceRefresh for auto-retry when encountering 401 Unauthorized
 */
export async function getGraphToken(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && graphState.cachedToken && graphState.tokenExpiresAt > now + 60000) {
    return graphState.cachedToken;
  }
  if (!forceRefresh && graphState.inFlightTokenPromise) {
    return graphState.inFlightTokenPromise;
  }

  const { tenantId, clientId, clientSecret } = getEnvConfig();

  if (!tenantId || !clientId || !clientSecret) {
    const missing = [];
    if (!tenantId) missing.push('AZURE_TENANT_ID');
    if (!clientId) missing.push('AZURE_CLIENT_ID');
    if (!clientSecret) missing.push('AZURE_CLIENT_SECRET');
    throw new Error(`Azure credentials missing on server: ${missing.join(', ')}. Please check Vercel environment variables.`);
  }

  const promise = (async () => {
    const tokenRes = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
        scope: 'https://graph.microsoft.com/.default',
      }),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      graphState.cachedToken = null;
      graphState.tokenExpiresAt = 0;
      console.error(`[Azure Token Authentication Error] Status: ${tokenRes.status}, Body: ${err}`);
      throw new Error(`Failed to authenticate with Microsoft Graph (${tokenRes.status}): ${err}`);
    }

    const data = await tokenRes.json();
    graphState.cachedToken = data.access_token;
    graphState.tokenExpiresAt = Date.now() + (data.expires_in || 3600) * 1000;
    return graphState.cachedToken;
  })();

  graphState.inFlightTokenPromise = promise;
  try {
    return await promise;
  } finally {
    if (graphState.inFlightTokenPromise === promise) {
      graphState.inFlightTokenPromise = null;
    }
  }
}

/**
 * Get user's OneDrive Drive ID (0ms via ONEDRIVE_DRIVE_ID env var or globalThis cache)
 */
export async function getUserDriveId(token) {
  const { userId, driveId: envDriveId } = getEnvConfig();
  if (envDriveId) return envDriveId;
  if (graphState.cachedDriveId) return graphState.cachedDriveId;
  if (graphState.inFlightDriveIdPromise) return graphState.inFlightDriveIdPromise;

  const promise = (async () => {
    const driveRes = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(userId)}/drive`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!driveRes.ok) {
      const err = await driveRes.text();
      throw new Error(`Failed to find OneDrive for ${userId} (${driveRes.status}): ${err}`);
    }

    const data = await driveRes.json();
    graphState.cachedDriveId = data.id;
    return graphState.cachedDriveId;
  })();

  graphState.inFlightDriveIdPromise = promise;
  try {
    return await promise;
  } finally {
    if (graphState.inFlightDriveIdPromise === promise) {
      graphState.inFlightDriveIdPromise = null;
    }
  }
}

/**
 * Ensure a folder path exists in OneDrive; if not, create it
 */
export async function ensureFolderExists(token, driveId, folderPath = '/Videos') {
  const cleanPath = folderPath.replace(/^\/+|\/+$/g, '');
  if (!cleanPath) {
    // Root folder
    const rootRes = await fetch(`https://graph.microsoft.com/v1.0/drives/${driveId}/root`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!rootRes.ok) throw new Error(`Cannot access drive root (${rootRes.status})`);
    const rootData = await rootRes.json();
    return rootData.id;
  }

  // Check if target folder already exists
  const checkUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${encodeURIComponent(cleanPath)}`;
  const checkRes = await fetch(checkUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (checkRes.ok) {
    const data = await checkRes.json();
    return data.id;
  }

  // Create folder segments sequentially
  const segments = cleanPath.split('/').filter(Boolean);
  let currentParentId = 'root';

  for (const seg of segments) {
    const checkSegUrl = currentParentId === 'root'
      ? `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${encodeURIComponent(seg)}`
      : `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${currentParentId}:/${encodeURIComponent(seg)}`;

    const segCheck = await fetch(checkSegUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (segCheck.ok) {
      const segData = await segCheck.json();
      currentParentId = segData.id;
    } else {
      const createUrl = currentParentId === 'root'
        ? `https://graph.microsoft.com/v1.0/drives/${driveId}/root/children`
        : `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${currentParentId}/children`;

      const createRes = await fetch(createUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: seg,
          folder: {},
          '@microsoft.graph.conflictBehavior': 'fail',
        }),
      });

      if (createRes.status === 409) {
        // Folder already exists or created concurrently
        const fetchUrl = currentParentId === 'root'
          ? `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${encodeURIComponent(seg)}`
          : `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${currentParentId}:/${encodeURIComponent(seg)}`;
        const fetchRes = await fetch(fetchUrl, { headers: { Authorization: `Bearer ${token}` } });
        if (fetchRes.ok) {
          const fetched = await fetchRes.json();
          currentParentId = fetched.id;
        } else {
          const err = await fetchRes.text();
          throw new Error(`Failed to resolve existing folder "${seg}": ${err}`);
        }
      } else if (!createRes.ok) {
        const err = await createRes.text();
        throw new Error(`Failed to create folder "${seg}" (${createRes.status}): ${err}`);
      } else {
        const created = await createRes.json();
        currentParentId = created.id;
      }
    }
  }

  return currentParentId;
}

/**
 * Request Microsoft Graph to create a Direct Upload Session
 * Pre-authenticates an uploadUrl that the client can directly PUT chunks to!
 * Features automatic token refresh on 401 and explicit error reporting.
 */
export async function createUploadSession(fileName, targetFolder = '/Videos') {
  let token = await getGraphToken();
  let driveId;
  try {
    driveId = await getUserDriveId(token);
  } catch (err) {
    if (err.message?.includes('401') || err.message?.includes('CompactToken')) {
      console.warn('[OneDrive] Token rejected (401), refreshing token...');
      token = await getGraphToken(true);
      driveId = await getUserDriveId(token);
    } else {
      throw err;
    }
  }

  let folderId;
  try {
    folderId = await ensureFolderExists(token, driveId, targetFolder);
  } catch (err) {
    if (err.message?.includes('401')) {
      console.warn('[OneDrive] Folder check returned 401, refreshing token...');
      token = await getGraphToken(true);
      folderId = await ensureFolderExists(token, driveId, targetFolder);
    } else {
      throw err;
    }
  }

  const sessionUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/createUploadSession`;

  let sessionRes = await fetch(sessionUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      item: {
        '@microsoft.graph.conflictBehavior': 'replace',
        name: fileName,
      },
    }),
  });

  if (sessionRes.status === 401) {
    console.warn('[OneDrive] createUploadSession returned 401, retrying with fresh token...');
    token = await getGraphToken(true);
    sessionRes = await fetch(sessionUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        item: {
          '@microsoft.graph.conflictBehavior': 'replace',
          name: fileName,
        },
      }),
    });
  }

  if (!sessionRes.ok) {
    const errText = await sessionRes.text();
    console.error(`[Microsoft Graph createUploadSession Error] Status: ${sessionRes.status}, Endpoint: ${sessionUrl}, Response: ${errText}`);
    throw new Error(`Microsoft Graph createUploadSession failed (${sessionRes.status}): ${errText}`);
  }

  const sessionData = await sessionRes.json();

  return {
    uploadUrl: sessionData.uploadUrl,
    expirationDateTime: sessionData.expirationDateTime,
    fileName,
    targetFolder,
    folderId,
    driveId,
  };
}

/**
 * Create N parallel Microsoft Graph Upload Sessions inside a folder at `${targetFolder}/${rawFileName}`
 * (part_00.bin .. part_{N-1}.bin) so browsers can saturate high-bandwidth uplinks with parallel TCP streams
 * while obeying Graph API's sequential-chunk-per-session rule.
 */
export async function createMultiPartUploadSessions(rawFileName, partCount, targetFolder = '/raw') {
  const safeCount = Math.max(2, Math.min(MAX_LANES, Math.floor(Number(partCount) || 2)));
  let token = await getGraphToken();
  let driveId;
  try {
    driveId = await getUserDriveId(token);
  } catch (err) {
    if (err.message?.includes('401') || err.message?.includes('CompactToken')) {
      token = await getGraphToken(true);
      driveId = await getUserDriveId(token);
    } else {
      throw err;
    }
  }

  const cleanParent = targetFolder.replace(/^\/+|\/+$/g, '');
  const partsFolderPath = `${cleanParent}/${rawFileName}`;
  let folderId;
  try {
    folderId = await ensureFolderExists(token, driveId, partsFolderPath);
  } catch (err) {
    if (err.message?.includes('401')) {
      token = await getGraphToken(true);
      folderId = await ensureFolderExists(token, driveId, partsFolderPath);
    } else {
      throw err;
    }
  }

  const parts = await Promise.all(
    Array.from({ length: safeCount }, async (_, index) => {
      const partName = `part_${String(index).padStart(2, '0')}.bin`;
      const sessionUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(partName)}:/createUploadSession`;
      let res = await fetch(sessionUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          item: {
            '@microsoft.graph.conflictBehavior': 'replace',
            name: partName,
          },
        }),
      });
      if (res.status === 401) {
        token = await getGraphToken(true);
        res = await fetch(sessionUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            item: {
              '@microsoft.graph.conflictBehavior': 'replace',
              name: partName,
            },
          }),
        });
      }
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Microsoft Graph createUploadSession failed for ${partName} (${res.status}): ${errText}`);
      }
      const data = await res.json();
      return {
        index,
        name: partName,
        uploadUrl: data.uploadUrl,
        expirationDateTime: data.expirationDateTime,
      };
    })
  );

  return {
    isMultipart: true,
    fileName: rawFileName,
    targetFolder,
    folderId,
    driveId,
    parts,
  };
}

/**
 * Fetch DriveItem details from OneDrive and format into a video record
 */
export async function getDriveItemVideoRecord(itemId, targetFolder = '/Videos') {
  const token = await getGraphToken();
  const driveId = await getUserDriveId(token);

  const res = await fetch(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${itemId}?expand=thumbnails`,
    { headers: { Authorization: `Bearer ${token}` } }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Failed to fetch OneDrive item (${res.status}): ${err}`);
  }

  const item = await res.json();
  const cleanTitle = item.name.replace(/\.[^/.]+$/, '');
  const thumbUrl = item.thumbnails?.[0]?.large?.url || item.thumbnails?.[0]?.medium?.url || '';

  const width = item.video?.width || 0;
  const height = item.video?.height || 0;
  const resolution = classifyResolution(width, height);
  const fps = item.video?.frameRate ? Math.round(item.video.frameRate) : 30;
  const codec = detectCodec(item.video?.fourCC, 'h264');

  return {
    onedrive_item_id: item.id,
    source_type: 'file',
    title: cleanTitle,
    description: `อัปโหลดเข้าโฟลเดอร์ ${targetFolder}`,
    file_size_bytes: item.size || 0,
    duration: item.video?.duration ? Math.floor(item.video.duration / 1000) : 0,
    resolution,
    fps,
    codec,
    thumbnail_url: thumbUrl,
    tags: ['Upload', resolution, `${fps}fps`, codec.toUpperCase()],
  };
}

/**
 * Create an HLS package folder in OneDrive (e.g. /Videos/hls_myvideo_123456)
 */
export async function createHlsFolder(parentFolder = '/Videos', subFolderName) {
  const token = await getGraphToken();
  const driveId = await getUserDriveId(token);

  const parentId = await ensureFolderExists(token, driveId, parentFolder);

  const createRes = await fetch(
    `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${parentId}/children`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: subFolderName,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'rename',
      }),
    }
  );

  if (!createRes.ok) {
    const err = await createRes.text();
    throw new Error(`Failed to create HLS folder "${subFolderName}": ${err}`);
  }

  const folderData = await createRes.json();
  return {
    folderId: folderData.id,
    folderName: folderData.name,
    parentFolder,
    driveId,
  };
}

/**
 * Direct PUT upload of HLS playlist or segment into OneDrive folder (< 4MB)
 */
export async function uploadHlsFileDirect(folderId, fileName, fileBuffer) {
  const token = await getGraphToken();
  const driveId = await getUserDriveId(token);

  const uploadUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/content`;

  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Length': fileBuffer.length.toString(),
      'Content-Type': fileName.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
    },
    body: fileBuffer,
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Failed to upload ${fileName} (${res.status}): ${err}`);
  }

  return await res.json();
}

/**
 * Upload Session for HLS files >= 4MB
 */
export async function createHlsFileUploadSession(folderId, fileName) {
  const token = await getGraphToken();
  const driveId = await getUserDriveId(token);

  const sessionUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/createUploadSession`;

  const sessionRes = await fetch(sessionUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      item: {
        '@microsoft.graph.conflictBehavior': 'replace',
        name: fileName,
      },
    }),
  });

  if (!sessionRes.ok) {
    const err = await sessionRes.text();
    throw new Error(`Failed to create upload session for ${fileName}: ${err}`);
  }

  return await sessionRes.json();
}


