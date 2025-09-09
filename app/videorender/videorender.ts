import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import path from 'path';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import fs from 'fs';
import multer from 'multer';
import { auth } from '../lib/auth.server';

// Helper function to get user ID from authenticated session
async function requireUserId(request: Request): Promise<string> {
  try {
    // Convert Express headers to Headers object for Better Auth
    const headers = new Headers();
    Object.entries(request.headers).forEach(([key, value]) => {
      if (typeof value === 'string') {
        headers.set(key, value);
      } else if (Array.isArray(value)) {
        headers.set(key, value.join(', '));
      }
    });
    
    const session = await auth.api?.getSession?.({ headers });
    const uid: string | undefined =
      session?.user?.id || session?.session?.userId;
    if (uid) return String(uid);
  } catch (error) {
    console.error("Failed to get session from Better Auth:", error);
  }
  
  // Fallback to fetch session endpoint
  const host = 
    (typeof request.headers['x-forwarded-host'] === 'string' ? request.headers['x-forwarded-host'] : 
     Array.isArray(request.headers['x-forwarded-host']) ? request.headers['x-forwarded-host'][0] : null) ||
    (typeof request.headers['host'] === 'string' ? request.headers['host'] : 
     Array.isArray(request.headers['host']) ? request.headers['host'][0] : null) ||
    "localhost:5173";
    
  const proto = 
    (typeof request.headers['x-forwarded-proto'] === 'string' ? request.headers['x-forwarded-proto'] : 
     Array.isArray(request.headers['x-forwarded-proto']) ? request.headers['x-forwarded-proto'][0] : null) ||
    (host.includes("localhost") ? "http" : "https");
    
  const base = `${proto}://${host}`;
  
  try {
    const cookieHeader = 
      typeof request.headers.cookie === 'string' ? request.headers.cookie : 
      Array.isArray(request.headers.cookie) ? request.headers.cookie[0] : "";
      
    const res = await fetch(`${base}/api/auth/session`, {
      headers: { Cookie: cookieHeader },
    });
    
    if (!res.ok) {
      throw new Error(`Session fetch failed with status: ${res.status}`);
    }
    
    const json = await res.json().catch(() => ({}));
    const uid2: string | undefined =
      json?.user?.id ||
      json?.userId ||
      json?.session?.userId ||
      json?.data?.user?.id;
    
    if (!uid2) {
      throw new Error("No valid user ID found in session");
    }
    
    return String(uid2);
  } catch (error) {
    console.error("Authentication failed:", error);
    throw new Error("Authentication required");
  }
}

// The composition you want to render
const compositionId = 'TimelineComposition';

// Global variable to store the bundle location
let bundleLocation: string | null = null;
let bundlePromise: Promise<string> | null = null;

// Function to initialize the bundle
async function initializeBundle(): Promise<string> {
  if (bundleLocation) {
    return bundleLocation;
  }
  
  if (bundlePromise) {
    return bundlePromise;
  }
  
  console.log('🔄 Starting bundle creation...');
  bundlePromise = bundle({
    entryPoint: path.resolve('./app/videorender/index.ts'),
    // If you have a webpack override in remotion.config.ts, pass it here as well.
  });
  
  try {
    bundleLocation = await bundlePromise;
    console.log('✅ Bundle created successfully:', bundleLocation);
    return bundleLocation;
  } catch (error) {
    console.error('❌ Bundle creation failed:', error);
    bundlePromise = null; // Reset promise so we can retry
    throw error;
  }
}

const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 8000;
const app = express();

// Enable CORS for all routes
app.use(cors({
  origin: ['http://localhost:5173', 'http://localhost:3000'],
  credentials: true
}));

// Parse JSON bodies
app.use(express.json());

// Serve static files from out/ directory with CORS headers
app.use('/media', express.static('out', {
  dotfiles: 'deny',
  index: false,
  setHeaders: (res, path) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
}));

// Configure multer for temporary storage - we'll handle auth and move files in the endpoint
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    // Use temporary directory, we'll move to proper location after auth
    const tempDir = path.join('out', 'temp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    cb(null, tempDir);
  },
  filename: (req, file, cb) => {
    // Generate temporary filename
    const tempId = `temp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const extension = path.extname(file.originalname);
    const filename = `${tempId}${extension}`;
    cb(null, filename);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB limit
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = /\.(mp4|webm|mov|avi|mkv|flv|wmv|m4v|mp3|wav|aac|ogg|flac|jpg|jpeg|png|gif|bmp|webp)$/i;
    if (allowedTypes.test(file.originalname)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only media files are allowed.'));
    }
  }
});

// Update the upload endpoint
app.post('/upload', upload.single('media'), async (req: Request, res: Response): Promise<void> => {
  try {
    console.log('📁 Upload request received');
    console.log('📁 Request body:', req.body);
    console.log('📁 File info:', req.file ? {
      filename: req.file.filename,
      originalname: req.file.originalname,
      size: req.file.size,
      path: req.file.path
    } : 'No file');

    if (!req.file) {
      res.status(400).json({ error: 'No file uploaded' });
      return;
    }

    // Authenticate user
    let userId: string;
    try {
      userId = await requireUserId(req);
      console.log(`🔐 User authenticated for upload: ${userId}`);
    } catch (error) {
      console.log(`❌ Authentication failed for upload: ${error instanceof Error ? error.message : 'Unknown error'}`);
      // Clean up temporary file
      if (fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      res.status(401).json({ 
        error: 'Authentication required',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
      return;
    }

    const projectId = req.headers['x-project-id'] || req.body.projectId || req.query.projectId || 'default';
    
    // Use original filename, but ensure it's safe and unique if needed
    const originalName = req.file.originalname;
    const extension = path.extname(originalName);
    const nameWithoutExt = path.basename(originalName, extension);
    
    // Create final directory structure
    const finalDir = path.join('out', userId, projectId);
    if (!fs.existsSync(finalDir)) {
      fs.mkdirSync(finalDir, { recursive: true });
    }
    
    // Check if file already exists and make it unique if necessary
    let finalFilename = originalName;
    let counter = 1;
    while (fs.existsSync(path.join(finalDir, finalFilename))) {
      finalFilename = `${nameWithoutExt}_${counter}${extension}`;
      counter++;
    }
    
    const finalPath = path.join(finalDir, finalFilename);
    
    // Move file from temp to final location
    fs.renameSync(req.file.path, finalPath);
    
    // Construct the hierarchical path for the URL
    const relativePath = `${userId}/${projectId}/${finalFilename}`;
    const fileUrl = `/media/${relativePath}`;
    const fullUrl = `http://localhost:${port}${fileUrl}`;

    console.log(`📁 File uploaded successfully: ${req.file.originalname} -> ${relativePath}`);

    res.json({
      success: true,
      filename: finalFilename,
      originalName: req.file.originalname,
      url: fileUrl,
      fullUrl: fullUrl,
      size: req.file.size,
      path: finalPath,
      userId: userId,
      projectId: projectId,
      videoId: finalFilename, // Assuming videoId is the final filename
      relativePath: relativePath
    });
  } catch (error) {
    console.error('Upload error:', error);
    
    // Clean up temporary file if it exists
    if (req.file && fs.existsSync(req.file.path)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (cleanupError) {
        console.warn('Could not clean up temp file:', cleanupError);
      }
    }
    
    res.status(500).json({ 
      error: 'File upload failed', 
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

// Bulk file upload endpoint
app.post('/upload-multiple', upload.array('media', 10), async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.files || req.files.length === 0) {
      res.status(400).json({ error: 'No files uploaded' });
      return;
    }

    // Authenticate user
    let userId: string;
    try {
      userId = await requireUserId(req);
      console.log(`🔐 User authenticated for bulk upload: ${userId} (${(req.files as Express.Multer.File[]).length} files)`);
    } catch (error) {
      console.log(`❌ Authentication failed for bulk upload: ${error instanceof Error ? error.message : 'Unknown error'}`);
      // Clean up temporary files
      (req.files as Express.Multer.File[]).forEach(file => {
        if (fs.existsSync(file.path)) {
          fs.unlinkSync(file.path);
        }
      });
      res.status(401).json({ 
        error: 'Authentication required',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
      return;
    }

    const projectId = req.headers['x-project-id'] || req.body.projectId || req.query.projectId || 'default';
    
    // Create final directory structure
    const finalDir = path.join('out', userId, projectId);
    if (!fs.existsSync(finalDir)) {
      fs.mkdirSync(finalDir, { recursive: true });
    }

    const uploadedFiles = (req.files as Express.Multer.File[]).map(file => {
      // Use original filename, but ensure it's safe and unique if needed
      const originalName = file.originalname;
      const extension = path.extname(originalName);
      const nameWithoutExt = path.basename(originalName, extension);
      
      // Check if file already exists and make it unique if necessary
      let finalFilename = originalName;
      let counter = 1;
      while (fs.existsSync(path.join(finalDir, finalFilename))) {
        finalFilename = `${nameWithoutExt}_${counter}${extension}`;
        counter++;
      }
      
      const finalPath = path.join(finalDir, finalFilename);
      
      // Move file from temp to final location
      fs.renameSync(file.path, finalPath);
      
      const relativePath = `${userId}/${projectId}/${finalFilename}`;
      const fileUrl = `/media/${relativePath}`;
      const fullUrl = `http://localhost:${port}${fileUrl}`;

      return {
        filename: finalFilename,
        originalName: file.originalname,
        url: fileUrl,
        fullUrl: fullUrl,
        size: file.size,
        path: finalPath,
        userId: userId,
        projectId: projectId,
        videoId: finalFilename, // Use the final filename as videoId
        relativePath: relativePath
      };
    });

    console.log(`📁 ${uploadedFiles.length} files uploaded for user ${userId}`);

    res.json({
      success: true,
      files: uploadedFiles
    });
  } catch (error) {
    console.error('Bulk upload error:', error);
    
    // Clean up temporary files
    if (req.files) {
      (req.files as Express.Multer.File[]).forEach(file => {
        if (fs.existsSync(file.path)) {
          try {
            fs.unlinkSync(file.path);
          } catch (cleanupError) {
            console.warn('Could not clean up temp file:', cleanupError);
          }
        }
      });
    }
    
    res.status(500).json({ error: 'Bulk file upload failed' });
  }
});

// Clone/copy media file endpoint
app.post('/clone-media', async (req: Request, res: Response): Promise<void> => {
  try {
    // Authenticate user first
    const userId = await requireUserId(req);
    
    const { filename, originalName, suffix } = req.body;
    
    if (!filename) {
      res.status(400).json({ error: 'Filename is required' });
      return;
    }
    
    const decodedFilename = decodeURIComponent(filename);
    const sourcePath = path.resolve('out', decodedFilename);
    
    // Security check - ensure source file is in the out directory
    if (!sourcePath.startsWith(path.resolve('out'))) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    
    // Additional security check - ensure user can only access their own files
    const expectedUserPath = path.resolve('out', userId);
    if (!sourcePath.startsWith(expectedUserPath)) {
      res.status(403).json({ error: 'Access denied - can only clone your own files' });
      return;
    }
    
    if (!fs.existsSync(sourcePath)) {
      res.status(404).json({ error: 'Source file not found' });
      return;
    }
    
    // Extract project ID from source path or use default
    const pathParts = path.relative(path.resolve('out'), sourcePath).split(path.sep);
    const sourceProjectId = pathParts.length >= 2 ? pathParts[1] : 'default';
    
    // Generate new filename with timestamp and suffix
    const timestamp = Date.now();
    const sourceExtension = path.extname(decodedFilename);
    const sourceNameWithoutExt = path.basename(decodedFilename, sourceExtension);
    const newFilename = `${sourceNameWithoutExt}_${suffix}_${timestamp}${sourceExtension}`;
    
    // Keep the clone in the same user/project directory
    const destDir = path.resolve('out', userId, sourceProjectId);
    const destPath = path.join(destDir, newFilename);
    
    // Copy the file
    fs.copyFileSync(sourcePath, destPath);
    
    const fileStats = fs.statSync(destPath);
    const relativePath = `${userId}/${sourceProjectId}/${newFilename}`;
    const fileUrl = `/media/${relativePath}`;
    const fullUrl = `http://localhost:${port}${fileUrl}`;
    
    console.log(`📋 File cloned: ${decodedFilename} -> ${relativePath}`);
    
    res.json({
      success: true,
      filename: newFilename,
      originalName: originalName || decodedFilename,
      url: fileUrl,
      fullUrl: fullUrl,
      size: fileStats.size,
      path: destPath,
      relativePath: relativePath
    });
  } catch (error) {
    console.error('Clone error:', error);
    if (error instanceof Error && error.message === 'Authentication required') {
      res.status(401).json({ error: 'Authentication required' });
    } else {
      res.status(500).json({ error: 'Failed to clone file' });
    }
  }
});

// Delete file endpoint
app.delete('/media/:filename', async (req: Request, res: Response): Promise<void> => {
  try {
    // Authenticate user first
    const userId = await requireUserId(req);
    
    const filename = decodeURIComponent(req.params.filename);
    const filePath = path.resolve('out', filename);
    
    // Security check - ensure file is in the out directory
    if (!filePath.startsWith(path.resolve('out'))) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    
    // Additional security check - ensure user can only delete their own files
    const expectedUserPath = path.resolve('out', userId);
    if (!filePath.startsWith(expectedUserPath)) {
      res.status(403).json({ error: 'Access denied - can only delete your own files' });
      return;
    }
    
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    
    fs.unlinkSync(filePath);
    console.log(`🗑️ File deleted by user ${userId}: ${filename}`);
    
    res.json({ 
      success: true, 
      message: `File ${filename} deleted successfully` 
    });
  } catch (error) {
    console.error('Delete error:', error);
    if (error instanceof Error && error.message === 'Authentication required') {
      res.status(401).json({ error: 'Authentication required' });
    } else {
      res.status(500).json({ error: 'Failed to delete file' });
    }
  }
});

// Health check endpoint to monitor system resources
app.get('/health', (req, res) => {
  const used = process.memoryUsage();
  res.json({
    status: 'ok',
    memory: {
      rss: `${Math.round(used.rss / 1024 / 1024)} MB`,
      heapTotal: `${Math.round(used.heapTotal / 1024 / 1024)} MB`,
      heapUsed: `${Math.round(used.heapUsed / 1024 / 1024)} MB`,
    },
    uptime: `${Math.round(process.uptime())} seconds`
  });
});

app.post('/render', async (req, res) => {
  try {
    // Ensure bundle is ready before rendering
    const currentBundleLocation = await initializeBundle();
    
    // Authenticate user and get project info
    const userId = await requireUserId(req);
    const projectId = req.headers['x-project-id'] || req.body.projectId || req.query.projectId || 'default';
    
    // Create user/project directory structure for renders
    const renderDir = path.join('out', userId, projectId);
    if (!fs.existsSync(renderDir)) {
      fs.mkdirSync(renderDir, { recursive: true });
    }
    
    // Get input props from POST body
    const inputProps = {
      timelineData: req.body.timelineData,
      durationInFrames: req.body.durationInFrames,
      compositionWidth: req.body.compositionWidth,
      compositionHeight: req.body.compositionHeight,
      getPixelsPerSecond: req.body.getPixelsPerSecond,
      isRendering: true,
    };

    // console.log("Input props:", typeof inputProps.compositionWidth);
    console.log("Input props:", JSON.stringify(inputProps, null, 2));
    // Get the composition you want to render
    const composition = await selectComposition({
      serveUrl: currentBundleLocation,
      id: compositionId,
      inputProps,
    });

    // const maxFrames = Math.min(composition.durationInFrames, 150); // Max 5 seconds at 30fps
    // console.log(`Starting ULTRA low-resource render. Limiting to ${maxFrames} frames (${maxFrames / 30}s)`);

    // Render optimized for 4vCPU, 8GB RAM server
    await renderMedia({
      composition,
      serveUrl: currentBundleLocation,
      codec: 'h264',
      outputLocation: path.join(renderDir, `${compositionId}.mp4`),
      inputProps,
      // Optimized settings for server hardware
      concurrency: 3, // Use 3 cores, leave 1 for system
      verbose: true,
      logLevel: 'info', // More detailed logging for server monitoring
      // Balanced encoding settings for server performance
      ffmpegOverride: ({ args }) => {
        return [
          ...args,
          '-preset', 'fast', // Good balance of speed and quality
          '-crf', '28', // Better quality than ultrafast setting
          '-threads', '3', // Use 3 threads for encoding
          '-tune', 'film', // Better quality for general content
          '-x264-params', 'ref=3:me=hex:subme=6:trellis=1', // Better quality settings
          '-g', '30', // Standard keyframe interval
          '-bf', '2', // Allow some B-frames for better compression
          '-maxrate', '5M', // Limit bitrate to prevent memory issues
          '-bufsize', '10M', // Buffer size for rate control
        ];
      },
      timeoutInMilliseconds: 900000, // 15 minute timeout for longer videos
    });

    console.log('✅ Render completed successfully');
    res.sendFile(path.resolve(renderDir, `${compositionId}.mp4`));

  } catch (err) {
    console.error('❌ Render failed:', err);

    // Clean up failed renders
    try {
      // Get the same user/project info for cleanup
      const userId = await requireUserId(req).catch(() => 'anonymous');
      const projectId = req.headers['x-project-id'] || req.body.projectId || req.query.projectId || 'default';
      const renderDir = path.join('out', userId, projectId);
      const outputPath = path.join(renderDir, `${compositionId}.mp4`);
      if (fs.existsSync(outputPath)) {
        fs.unlinkSync(outputPath);
        console.log('🧹 Cleaned up partial file');
      }
    } catch (cleanupErr) {
      console.warn('⚠️ Could not clean up:', cleanupErr);
    }

    res.status(500).json({
      error: 'Video rendering failed',
      message: err instanceof Error ? err.message : 'Unknown error occurred',
      tip: 'Check server logs for more details.'
    });
  }
});

// Initialize bundle when server starts
async function startServer() {
  try {
    console.log('🚀 Starting video render server...');
    
    // Initialize bundle in the background
    initializeBundle().catch(error => {
      console.warn('⚠️ Bundle initialization failed, will retry on first render request:', error.message);
    });
    
    app.listen(port, '0.0.0.0', () => {
      console.log(`🚀 Server running on http://localhost:${port}`);
      console.log(`📁 Files will be stored in hierarchical structure: out/userId/projectId/videoId`);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown handling
process.on('SIGINT', () => {
  console.log('\n🛑 Received SIGINT, shutting down gracefully...');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n🛑 Received SIGTERM, shutting down gracefully...');
  process.exit(0);
});

// Start the server
// Graceful shutdown handling
process.on('SIGINT', () => {
  console.log('\n🛑 Received SIGINT, shutting down gracefully...');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n🛑 Received SIGTERM, shutting down gracefully...');
  process.exit(0);
});

startServer();
