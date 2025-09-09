import { useState, useCallback, useEffect } from "react"
import axios from "axios"
import { type MediaBinItem, type ScrubberState, type StoryboardData, PIXELS_PER_SECOND, FPS } from "~/components/timeline/types"
import { generateUUID } from "~/utils/uuid"
import { apiUrl } from "~/utils/api"
import { useParams } from "react-router";
import { useAuth } from "~/hooks/useAuth";
import { toast } from "sonner";

// Delete media file from server
export const deleteMediaFile = async (
  filename: string
): Promise<{ success: boolean; message?: string; error?: string }> => {
  try {
    const response = await fetch(
      apiUrl(`/media/${encodeURIComponent(filename)}`),
      {
        method: "DELETE",
        credentials: 'include', // Include authentication cookies
      }
    );

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(errorData.error || "Failed to delete file");
    }

    return await response.json();
  } catch (error) {
    console.error("Delete API error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error occurred",
    };
  }
};

// Clone/copy media file on server
export const cloneMediaFile = async (
  filename: string,
  originalName: string,
  suffix: string
): Promise<{
  success: boolean;
  filename?: string;
  originalName?: string;
  url?: string;
  fullUrl?: string;
  size?: number;
  error?: string;
}> => {
  try {
    const response = await fetch(apiUrl("/clone-media"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      credentials: 'include', // Include authentication cookies
      body: JSON.stringify({
        filename,
        originalName,
        suffix,
      }),
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(errorData.error || "Failed to clone file");
    }

    return await response.json();
  } catch (error) {
    console.error("Clone API error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error occurred",
    };
  }
};

// Helper function to get media metadata
const getMediaMetadata = (
  file: File,
  mediaType: "video" | "image" | "audio"
): Promise<{
  durationInSeconds?: number;
  width: number;
  height: number;
}> => {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);

    if (mediaType === "video") {
      const video = document.createElement("video");
      video.preload = "metadata";

      video.onloadedmetadata = () => {
        const width = video.videoWidth;
        const height = video.videoHeight;
        const durationInSeconds = video.duration;

        URL.revokeObjectURL(url);
        resolve({
          durationInSeconds: isFinite(durationInSeconds)
            ? durationInSeconds
            : undefined,
          width,
          height,
        });
      };

      video.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Failed to load video metadata"));
      };

      video.src = url;
    } else if (mediaType === "image") {
      const img = new Image();

      img.onload = () => {
        const width = img.naturalWidth;
        const height = img.naturalHeight;

        URL.revokeObjectURL(url);
        resolve({
          durationInSeconds: undefined, // Images don't have duration
          width,
          height,
        });
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Failed to load image metadata"));
      };

      img.src = url;
    } else if (mediaType === "audio") {
      const audio = document.createElement("audio");
      audio.preload = "metadata";

      audio.onloadedmetadata = () => {
        const durationInSeconds = audio.duration;

        URL.revokeObjectURL(url);
        resolve({
          durationInSeconds: isFinite(durationInSeconds)
            ? durationInSeconds
            : undefined,
          width: 0, // Audio files don't have visual dimensions
          height: 0,
        });
      };

      audio.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Failed to load audio metadata"));
      };

      audio.src = url;
    }
  });
};

export const useMediaBin = (
  handleDeleteScrubbersByMediaBinId: (mediaBinId: string) => void
) => {
  const [mediaBinItems, setMediaBinItems] = useState<MediaBinItem[]>([]);
  const [isMediaLoading, setIsMediaLoading] = useState<boolean>(true);
  const params = useParams();
  const projectId = params?.id as string | undefined;
  const { user } = useAuth();
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: MediaBinItem;
  } | null>(null);

  // Hydrate existing assets for the logged-in user
  // DISABLED: Loading assets feature temporarily commented out
  /*
  useEffect(() => {
    const loadAssets = async () => {
      try {
        const url = projectId
          ? `/api/assets?projectId=${encodeURIComponent(projectId)}`
          : "/api/assets";
        const res = await fetch(apiUrl(url, false, true), {
          credentials: "include",
        });
        if (!res.ok) return;
        const json = await res.json();
        const assets = (json.assets || []) as Array<{
          id: string;
          name: string;
          mediaUrlRemote: string;
          width: number | null;
          height: number | null;
          durationInSeconds: number | null;
        }>;
        const items: MediaBinItem[] = assets.map((a) => ({
          id: a.id,
          name: a.name,
          mediaType: ((): "video" | "image" | "audio" | "text" => {
            const ext = a.name.toLowerCase();
            if (/(mp4|mov|webm|mkv|avi)$/.test(ext)) return "video";
            if (/(mp3|wav|aac|ogg|flac)$/.test(ext)) return "audio";
            if (/(jpg|jpeg|png|gif|bmp|webp)$/.test(ext)) return "image";
            return "image";
          })(),
          mediaUrlLocal: null, // restored assets will use remote URL; local may be null
          mediaUrlRemote: a.mediaUrlRemote,
          durationInSeconds: a.durationInSeconds ?? 0,
          media_width: a.width ?? 0,
          media_height: a.height ?? 0,
          text: null,
          isUploading: false,
          uploadProgress: null,
          left_transition_id: null,
          right_transition_id: null,
        }));
        // Merge: keep existing text items, replace non-text items with fetched assets
        setMediaBinItems((prev) => {
          const textItems = prev.filter((i) => i.mediaType === "text");
          return [...textItems, ...items];
        });
      } catch (e) {
        console.error("Failed to load assets", e);
      } finally {
        setIsMediaLoading(false);
      }
    };
    loadAssets();
  }, [projectId]);
  */

  // Manually set loading to false since we're not loading assets
  useEffect(() => {
    setIsMediaLoading(false);
  }, []);

  const handleAddMediaToBin = useCallback(async (file: File) => {
    const id = generateUUID(); // This will be our videoId
    const name = file.name;
    let mediaType: "video" | "image" | "audio";
    if (file.type.startsWith("video/")) mediaType = "video";
    else if (file.type.startsWith("image/")) mediaType = "image";
    else if (file.type.startsWith("audio/")) mediaType = "audio";
    else {
      alert("Unsupported file type. Please select a video or image.");
      return;
    }

    console.log("Adding to bin:", name, mediaType);

    try {
      const mediaUrlLocal = URL.createObjectURL(file);

      console.log(`Parsing ${mediaType} file for metadata...`);
      const metadata = await getMediaMetadata(file, mediaType);
      console.log("Media metadata:", metadata);

      // Add item to media bin immediately
      const newItem: MediaBinItem = {
        id,
        name,
        mediaType,
        mediaUrlLocal,
        mediaUrlRemote: null,
        durationInSeconds: metadata.durationInSeconds ?? 0,
        media_width: metadata.width,
        media_height: metadata.height,
        text: null,
        isUploading: true,
        uploadProgress: 0,
        left_transition_id: null,
        right_transition_id: null,
        groupped_scrubbers: null,
      };
      setMediaBinItems(prev => [...prev, newItem]);

      // Create FormData with hierarchical info
      const formData = new FormData();
      formData.append('media', file);
      formData.append('videoId', id);
      if (projectId) {
        formData.append('projectId', projectId);
      }

      console.log("Uploading file to server with hierarchical structure...");
      const uploadResponse = await axios.post(apiUrl('/upload'), formData, {
        headers: {
          // Send actual user ID from auth context
          'x-user-id': user?.id || 'anonymous',
          'x-project-id': projectId || 'default',
        },
        withCredentials: true, // Include authentication cookies
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total) {
            const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total);
            console.log(`Upload progress: ${percentCompleted}%`);

            setMediaBinItems(prev =>
              prev.map(item =>
                item.id === id
                  ? { ...item, uploadProgress: percentCompleted }
                  : item
              )
            );
          }
        }
      });

      const uploadResult = uploadResponse.data;
      console.log("Upload successful:", uploadResult);

      // Update with hierarchical URL structure
      setMediaBinItems(prev =>
        prev.map(item =>
          item.id === id
            ? {
              ...item,
              mediaUrlRemote: uploadResult.fullUrl,
              isUploading: false,
              uploadProgress: null,
              // Store additional metadata
              userId: uploadResult.userId,
              projectId: uploadResult.projectId,
              relativePath: uploadResult.relativePath
            }
            : item
        )
      );

    } catch (error) {
      console.error("Error adding media to bin:", error);
      setMediaBinItems(prev => prev.filter(item => item.id !== id));
      throw new Error(`Failed to add media: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }, [projectId]);

  const handleAddTextToBin = useCallback((
    textContent: string,
    fontSize: number,
    fontFamily: string,
    color: string,
    textAlign: "left" | "center" | "right",
    fontWeight: "normal" | "bold"
  ) => {
    const newItem: MediaBinItem = {
      id: generateUUID(),
      name: textContent,
      mediaType: "text",
      media_width: 0,
      media_height: 0,
      text: {
        textContent,
        fontSize,
        fontFamily,
        color,
        textAlign,
        fontWeight,
        template: null,       // for now, maybe we can also allow text to have a template (same ones from captions)
      },
      mediaUrlLocal: null,
      mediaUrlRemote: null,
      durationInSeconds: 0,     // interesting code. i wish i remembered why i did this. maybe there's a better way.
      isUploading: false,
      uploadProgress: null,
      left_transition_id: null,
      right_transition_id: null,
      groupped_scrubbers: null,
    };
    setMediaBinItems(prev => [...prev, newItem]);
  }, []);

  const getMediaBinItems = useCallback(() => mediaBinItems, [mediaBinItems]);

  const setTextItems = useCallback((textItems: MediaBinItem[]) => {
    setMediaBinItems((prev) => {
      const withoutText = prev.filter((i) => i.mediaType !== "text");
      return [
        ...withoutText,
        ...textItems.map(
          (t): MediaBinItem => ({
            ...t,
            mediaType: "text" as const,
            mediaUrlLocal: null,
            mediaUrlRemote: null,
            isUploading: false,
            uploadProgress: null,
          })
        ),
      ];
    });
  }, []);

  const handleDeleteMedia = useCallback(async (item: MediaBinItem) => {
    try {
      if (item.mediaType === "text" || item.mediaType === "groupped_scrubber") {
        setMediaBinItems(prev => prev.filter(binItem => binItem.id !== item.id));

        // Also remove any scrubbers from the timeline that use this media
        if (handleDeleteScrubbersByMediaBinId) {
          handleDeleteScrubbersByMediaBinId(item.id);
        }

        if (!item.mediaUrlRemote) {
          console.error("No remote URL found for media item");
          return;
        }
      }
      // Call authenticated delete by asset id
      const assetId = item.id;
      const res = await fetch(apiUrl(`/api/assets/${assetId}`, false, true), {
        method: "DELETE",
        credentials: "include",
      });
      if (res.ok) {
        console.log(`Media deleted: ${item.name}`);
        // Remove from media bin state
        setMediaBinItems((prev) =>
          prev.filter((binItem) => binItem.id !== item.id)
        );
        // Also remove any scrubbers from the timeline that use this media
        if (handleDeleteScrubbersByMediaBinId) {
          handleDeleteScrubbersByMediaBinId(item.id);
        }
      } else {
        console.error("Failed to delete media:", await res.text());
      }
    } catch (error) {
      console.error("Error deleting media:", error);
    }
  }, [handleDeleteScrubbersByMediaBinId]);

  const handleSplitAudio = useCallback(async (videoItem: MediaBinItem) => {
    if (videoItem.mediaType !== "video") {
      throw new Error("Can only split audio from video files");
    }

    try {
      // Extract filename from mediaUrlRemote URL
      if (!videoItem.mediaUrlRemote) {
        throw new Error("No remote URL found for video item");
      }

      // Clone via authenticated API (server will copy within out/ and record)
      const res = await fetch(
        apiUrl(`/api/assets/${videoItem.id}/clone`, false, true),
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ suffix: "(Audio)" }),
        }
      );
      if (!res.ok) throw new Error("Failed to clone media file");
      const cloneResult = await res.json();

      // Create a new audio media item using returned URL
      const audioItem: MediaBinItem = {
        id: generateUUID(),
        name: `${videoItem.name} (Audio)`,
        mediaType: "audio",
        mediaUrlLocal: videoItem.mediaUrlLocal, // Reuse the original video's blob URL
        mediaUrlRemote: cloneResult.asset?.mediaUrlRemote!,
        durationInSeconds: videoItem.durationInSeconds,
        media_width: 0, // Audio doesn't have visual dimensions
        media_height: 0,
        text: null,
        isUploading: false,
        uploadProgress: null,
        left_transition_id: null,
        right_transition_id: null,
        groupped_scrubbers: null,
      };

      // Add the audio item to the media bin
      setMediaBinItems((prev) => [...prev, audioItem]);
      setContextMenu(null); // Close context menu after action

      console.log(
        `Audio split successful: ${videoItem.name} -> ${audioItem.name}`
      );
    } catch (error) {
      console.error("Error splitting audio:", error);
      throw error;
    }
  }, []);

  // Handle right-click to show context menu
  const handleContextMenu = useCallback(
    (e: React.MouseEvent, item: MediaBinItem) => {
      e.preventDefault();
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        item,
      });
    },
    []
  );

  // Handle context menu actions
  const handleDeleteFromContext = useCallback(async () => {
    if (!contextMenu) return;
    await handleDeleteMedia(contextMenu.item);
    setContextMenu(null);
  }, [contextMenu, handleDeleteMedia]);

  const handleSplitAudioFromContext = useCallback(async () => {
    if (!contextMenu) return;
    await handleSplitAudio(contextMenu.item);
  }, [contextMenu, handleSplitAudio]);

  // Close context menu when clicking outside
  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const handleAddGroupToMediaBin = useCallback((groupedScrubber: ScrubberState, currentPixelsPerSecond: number) => {
    // Calculate the actual duration in seconds by dividing the current pixel width
    // by the current zoom-adjusted pixels per second - this gives us the true duration
    // regardless of zoom level
    const actualDurationInSeconds = groupedScrubber.width / currentPixelsPerSecond;

    // Create a new media bin item from the grouped scrubber
    const newItem: MediaBinItem = {
      id: groupedScrubber.id,
      name: groupedScrubber.name || "Grouped Media",
      mediaType: "groupped_scrubber",
      mediaUrlLocal: null,
      mediaUrlRemote: null,
      durationInSeconds: actualDurationInSeconds,
      media_width: groupedScrubber.media_width || 0,
      media_height: groupedScrubber.media_height || 0,
      text: null,
      isUploading: false,
      uploadProgress: null,
      left_transition_id: null,
      right_transition_id: null,
      groupped_scrubbers: groupedScrubber.groupped_scrubbers,
    };

    setMediaBinItems(prev => [...prev, newItem]);
    console.log("Added grouped scrubber to media bin:", newItem.name);
  }, []);

  // Handle storyboard import - uses files already in media bin
  const handleImportStoryboard = useCallback(async (
    clearTimeline: () => void,
    addScrubberToTrack: (scrubber: any, trackIndex: number, position: number) => void
  ) => {
    console.log('Starting storyboard import process...');
    try {
      // Step 1: Prompt user to select storyboard JSON file
      console.log('Step 1: Prompting for JSON file selection...');
      const jsonFile = await new Promise<File>((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.onchange = (e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          if (file) {
            resolve(file);
          } else {
            reject(new Error('No JSON file selected'));
          }
        };
        input.click();
      });

      // Step 2: Parse JSON
      console.log('Step 2: Parsing JSON file...');
      const jsonText = await jsonFile.text();
      const storyboardData: StoryboardData = JSON.parse(jsonText);
      console.log('JSON parsed successfully');
      
      // Validate JSON structure
      if (!storyboardData.audio_segment || !storyboardData.video_segments) {
        throw new Error('Invalid storyboard JSON: missing audio_segment or video_segments');
      }
      
      if (!Array.isArray(storyboardData.video_segments) || storyboardData.video_segments.length === 0) {
        throw new Error('Invalid storyboard JSON: video_segments must be a non-empty array');
      }
      
      console.log('Storyboard data loaded:', {
        audioSegment: storyboardData.audio_segment,
        videoSegmentsCount: storyboardData.video_segments.length
      });

      // Step 3: Check if required files are available in media bin
      const audioFileName = storyboardData.audio_segment.file_path.split('/').pop() || '';
      console.log('Looking for audio file:', audioFileName);
      
      // Find audio file in media bin (match by filename or accept any audio file)
      const audioItem = mediaBinItems.find(item => 
        item.mediaType === 'audio' && (
          item.name === audioFileName || 
          item.name.includes(audioFileName.split('.')[0]) ||
          audioFileName.includes(item.name.split('.')[0])
        )
      ) || mediaBinItems.find(item => item.mediaType === 'audio'); // Fallback to any audio file
      
      if (!audioItem) {
        throw new Error('No audio file found in media bin. Please import the audio file first.');
      }
      
      console.log('Found audio file:', audioItem.name);

      // Find video files in media bin
      const missingVideos: string[] = [];
      const videoItems: { item: MediaBinItem; segment: any }[] = [];
      
      for (const segment of storyboardData.video_segments) {
        const videoFileName = segment.file_path;
        console.log('Looking for video file:', videoFileName);
        
        // Try to match by exact name first, then by partial name
        const videoItem = mediaBinItems.find(item => 
          item.mediaType === 'video' && (
            item.name === videoFileName ||
            item.name.includes(videoFileName.split('.')[0]) ||
            videoFileName.includes(item.name.split('.')[0])
          )
        );
        
        if (videoItem) {
          console.log('Found video file:', videoItem.name, 'for segment:', videoFileName);
          videoItems.push({ item: videoItem, segment });
        } else {
          console.log('Missing video file:', videoFileName);
          missingVideos.push(videoFileName);
        }
      }
      
      if (missingVideos.length > 0) {
        throw new Error(`Missing video files in media bin: ${missingVideos.join(', ')}. Please import these files first.`);
      }

      console.log('All required files found in media bin!');
      
      // Step 4: Clear existing timeline (but keep media bin)
      clearTimeline();
      toast.success("Arranging timeline according to storyboard...");

      // Step 5: Add audio to Track 1 with trimming
      const fullAudioDuration = audioItem.durationInSeconds;
      
      // Calculate trim values for audio
      const audioTrimBefore = Math.round(storyboardData.audio_segment.start_time_sec * FPS);
      const audioTrimAfter = Math.round((fullAudioDuration - storyboardData.audio_segment.end_time_sec) * FPS);
      
      // Fix audio trim calculation - only apply if meaningful
      let validAudioTrimBefore: number | null = null;
      let validAudioTrimAfter: number | null = null;
      
      // Only apply trimming if there's a meaningful difference (at least 30 frames = 1 second)
      if (audioTrimBefore > 30) {
        validAudioTrimBefore = audioTrimBefore;
      }
      if (audioTrimAfter > 30 && audioTrimAfter > (validAudioTrimBefore || 0) + 30) {
        validAudioTrimAfter = audioTrimAfter;
      }
      
      console.log('Audio trim values:', {
        originalDuration: fullAudioDuration,
        segmentStart: storyboardData.audio_segment.start_time_sec,
        segmentEnd: storyboardData.audio_segment.end_time_sec,
        segmentDuration: storyboardData.audio_segment.duration_sec,
        trimBefore: validAudioTrimBefore,
        trimAfter: validAudioTrimAfter
      });
      
      // Create audio scrubber for timeline
      const audioScrubber = {
        ...audioItem,
        id: generateUUID(), // Generate unique ID for the scrubber instance
        left: 0,
        y: 0,
        width: storyboardData.audio_segment.duration_sec * PIXELS_PER_SECOND,
        sourceMediaBinId: audioItem.id, // Keep reference to original media bin item
        left_player: 0,
        top_player: 0,
        width_player: 1920,
        height_player: 1080,
        is_dragging: false,
        trimBefore: validAudioTrimBefore,
        trimAfter: validAudioTrimAfter,
        durationInSeconds: storyboardData.audio_segment.duration_sec,
        isMuted: false, // Audio should play
      };
      
      addScrubberToTrack(audioScrubber, 0, 0);
      console.log('Added audio to Track 1');

      // Step 6: Add videos to Track 2 sequentially with trimming
      let currentPosition = 0;
      
      for (let i = 0; i < videoItems.length; i++) {
        const { item: videoItem, segment } = videoItems[i];
        
        // Calculate trim values for video
        const videoTrimBefore = Math.round(segment.start_time_sec * FPS);
        const videoTrimAfter = Math.round((videoItem.durationInSeconds - segment.end_time_sec) * FPS);
        
        // Fix trim calculation - if the calculated values are too close, use null (no trimming)
        let validTrimBefore: number | null = null;
        let validTrimAfter: number | null = null;
        
        // Only apply trimming if there's a meaningful difference (at least 30 frames = 1 second)
        if (videoTrimBefore > 30) {
          validTrimBefore = videoTrimBefore;
        }
        if (videoTrimAfter > 30 && videoTrimAfter > (validTrimBefore || 0) + 30) {
          validTrimAfter = videoTrimAfter;
        }
        
        console.log(`Video ${i + 1} trim values:`, {
          originalDuration: videoItem.durationInSeconds,
          segmentStart: segment.start_time_sec,
          segmentEnd: segment.end_time_sec,
          segmentDuration: segment.duration_sec,
          trimBefore: validTrimBefore,
          trimAfter: validTrimAfter
        });
        
        // Create video scrubber for timeline with unique ID
        const videoScrubber = {
          ...videoItem,
          id: generateUUID(), // Generate unique ID for each scrubber instance
          left: currentPosition,
          y: 1,
          width: segment.duration_sec * PIXELS_PER_SECOND,
          sourceMediaBinId: videoItem.id, // Keep reference to original media bin item
          left_player: 0,
          top_player: 0,
          width_player: videoItem.media_width,
          height_player: videoItem.media_height,
          is_dragging: false,
          trimBefore: validTrimBefore,
          trimAfter: validTrimAfter,
          durationInSeconds: segment.duration_sec,
          isMuted: true, // Videos should be muted
        };
        
        addScrubberToTrack(videoScrubber, 1, currentPosition);
        console.log(`Added video ${i + 1} to Track 2:`, videoItem.name, 'with ID:', videoScrubber.id);
        
        // Move position for next video
        currentPosition += segment.duration_sec * PIXELS_PER_SECOND;
      }
      
      toast.success(`Successfully arranged timeline with ${storyboardData.video_segments.length} video segments!`);
      
    } catch (error) {
      console.error("Error importing storyboard:", error);
      toast.error(`Failed to import storyboard: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }, [mediaBinItems]);

  return {
    mediaBinItems,
    isMediaLoading,
    getMediaBinItems,
    setTextItems,
    handleAddMediaToBin,
    handleAddTextToBin,
    handleDeleteMedia,
    handleSplitAudio,
    handleAddGroupToMediaBin,
    handleImportStoryboard,
    contextMenu,
    handleContextMenu,
    handleDeleteFromContext,
    handleSplitAudioFromContext,
    handleCloseContextMenu,
  };
};
