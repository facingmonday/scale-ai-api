const FileModel = require("./files.model");
const storage = require("../../lib/spaces");
const access = require("./access");

exports.download = async function (req, res, next) {
  try {
    const file = await FileModel.findOne({
      ...access.visible(req),
      _id: req.params.id,
    }).lean();
    if (!file?.key)
      return res.status(404).json({ error: "File not available" });
    const key = file.standingsHash
      ? await require("../teachingTools/results").downloadKey(file)
      : file.key;
    if (!key) return res.status(404).json({ error: "File not available" });
    res.attachment(file.name || file.fileName || "download");
    res.set({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "application/octet-stream",
    });
    const stream = storage.readVaultFile(
      file.bucket || process.env.SPACES_BUCKET,
      key,
    );
    stream.on("error", () => {
      if (res.headersSent) return res.destroy();
      res.removeHeader("Content-Disposition");
      res.status(502).json({ error: "File unavailable." });
    });
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
};

exports.get = async function (req, res, next) {
  try {
    const query = access.visible(req);
    res.set("Cache-Control", "private, no-store");

    // Apply optional query filters (tag, folder, search text)
    const { tag, folder, search, challengeId } = req.query;
    if (challengeId) {
      if (!require("mongoose").isObjectIdOrHexString(challengeId))
        return res.status(400).json({ error: "Choose a challenge." });
      query.$or = [{ challengeId }, { teachingChallenges: challengeId }];
    }
    if (tag && tag !== "all") {
      query.tags = tag;
    }
    if (folder) {
      if (folder === "root") {
        query.folder = null;
      } else {
        query.folder = folder;
      }
    }
    if (search && search.trim() !== "") {
      const searchRegex = new RegExp(search.trim(), "i");
      query.$and = query.$and || [];
      query.$and.push({
        $or: [{ title: searchRegex }, { name: searchRegex }],
      });
    }

    const files = await FileModel.find(query)
      .populate({
        path: "tags",
        match: {
          classroomId: req.activeClassroom._id,
          organization: req.organization._id,
        },
      })
      .populate({
        path: "folder",
        match: {
          classroomId: req.activeClassroom._id,
          organization: req.organization._id,
        },
      })
      .populate("userId", "firstName lastName")
      .sort({ createdDate: -1 })
      .lean();

    res.status(200).json({ success: true, data: files.map(access.present) });
  } catch (error) {
    console.error("Error getting files:", error);
    res.status(500).json({ error: "Error getting files" });
  }
};

async function validReferences(file, req) {
  const scope = {
    organization: req.organization._id,
    classroomId: req.activeClassroom._id,
  };
  if (
    file.folder &&
    !(await require("../folders/folders.model").exists({
      ...scope,
      _id: file.folder,
    }))
  )
    return false;
  if (file.tags?.length) {
    const count = await require("../tags/tags.model").countDocuments({
      ...scope,
      _id: { $in: file.tags },
    });
    if (count !== new Set(file.tags.map(String)).size) return false;
  }
  if (file.visibility === "student")
    return (
      !!file.userId &&
      !!(await require("../enrollment/enrollment.model").exists({
        ...scope,
        userId: file.userId,
        role: "member",
        isRemoved: false,
      }))
    );
  return true;
}

exports.uploadFile = async function (req, res) {
  try {
    const classroomId = req.activeClassroom._id;
    const { title, tags, visibility, userId, folder, targetLevel } = req.body;

    if (!req.file) {
      return res.status(400).json({ error: "No file was uploaded" });
    }

    if (targetLevel === "organization")
      return res.status(403).json({ error: "Classroom access required" });
    const getFileType = (mimetype) => {
      if (mimetype.startsWith("image/")) return "image";
      if (mimetype.startsWith("video/")) return "video";
      if (mimetype.startsWith("audio/")) return "audio";
      if (
        mimetype.startsWith("application/pdf") ||
        mimetype.startsWith("application/msword") ||
        mimetype.startsWith("application/vnd.openxmlformats-officedocument")
      )
        return "document";
      return "other";
    };

    let parsedTags = [];
    if (tags) {
      try {
        parsedTags = typeof tags === "string" ? JSON.parse(tags) : tags;
      } catch (e) {
        parsedTags = String(tags)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
      }
    }

    const file = new FileModel({
      name: req.file.originalname,
      title: title || req.file.originalname,
      type: getFileType(req.file.mimetype),
      mimeType: req.file.mimetype,
      fileSize: req.file.size || 0,
      bucket:
        req.fileData?.bucket || req.file.bucket || process.env.SPACES_BUCKET,
      key: req.fileData?.key || req.file.key,
      folder: folder && folder !== "root" ? folder : null,
      tags: parsedTags,
      visibility: visibility || "everyone",
      userId: visibility === "student" && userId ? userId : null,
      classroomId,
      organization: req.organization?._id,
      createdBy: req.clerkUser.id,
      updatedBy: req.clerkUser.id,
    });

    if (!(await validReferences(file, req)))
      return res
        .status(400)
        .json({
          error: "Choose tags, a folder and a recipient from this classroom.",
        });
    await file.save();
    res.status(201).json({ success: true, data: access.present(file) });
  } catch (error) {
    console.error("Error uploading file:", error);
    res.status(500).json({ error: error.message });
  }
};

exports.update = async function (req, res) {
  try {
    const { id } = req.params;
    const classroomId = req.activeClassroom._id;
    const { title, tags, visibility, userId, folder } = req.body;

    const file = await FileModel.findOne({
      _id: id,
      classroomId,
      organization: req.organization._id,
      teachingTool: null,
    });
    if (!file) {
      return res.status(404).json({ error: "File not found" });
    }

    if (req.classroomRole !== "admin" && file.createdBy !== req.clerkUser.id)
      return res.status(403).json({ error: "Permission denied" });
    if (title !== undefined) file.title = title;
    if (folder !== undefined) {
      file.folder = folder && folder !== "root" ? folder : null;
    }
    if (tags !== undefined) {
      try {
        file.tags = typeof tags === "string" ? JSON.parse(tags) : tags;
      } catch (e) {
        file.tags = String(tags)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
      }
    }
    if (visibility !== undefined) {
      file.visibility = visibility;
      file.userId = visibility === "student" && userId ? userId : null;
    }
    file.updatedBy = req.clerkUser.id;
    file.updatedDate = new Date();

    if (!(await validReferences(file, req)))
      return res
        .status(400)
        .json({
          error: "Choose tags, a folder and a recipient from this classroom.",
        });
    await file.save();
    res.status(200).json({ success: true, data: access.present(file) });
  } catch (error) {
    console.error("Error updating file:", error);
    res.status(500).json({ error: error.message });
  }
};

exports.remove = async function (req, res) {
  try {
    const { id } = req.params;
    const classroomId = req.activeClassroom._id;
    const file = await FileModel.findOne({
      _id: id,
      classroomId,
      organization: req.organization._id,
      teachingTool: null,
    });

    if (!file) {
      return res.status(404).json({ error: "File not found" });
    }

    // Permission check: only admin or creator
    const isTeacher = req.classroomRole === "admin";
    const isCreator = file.createdBy === req.clerkUser.id;

    if (!isTeacher && !isCreator) {
      return res
        .status(403)
        .json({ error: "Unauthorized to delete this file" });
    }

    await access.remove(file);
    res
      .status(200)
      .json({ success: true, message: "File removed successfully" });
  } catch (error) {
    console.error("Error removing file:", error);
    res.status(500).json({ error: error.message });
  }
};

exports.copy = async function (req, res) {
  try {
    const { id } = req.params;
    const { targetClassroomId } = req.body;
    const sourceClassroomId = req.activeClassroom._id;
    if (req.classroomRole !== "admin")
      return res.status(403).json({ error: "Classroom access required" });

    if (!targetClassroomId) {
      return res.status(400).json({ error: "targetClassroomId is required" });
    }

    const file = await FileModel.findOne({
      _id: id,
      organization: req.organization._id,
      classroomId: sourceClassroomId,
      teachingTool: null,
    });
    if (!file) return res.status(404).json({ error: "File not found." });

    // Validate that target classroom exists and user has admin permissions
    const ClassroomModel = require("../classroom/classroom.model");
    try {
      await ClassroomModel.validateAdminAccess(
        targetClassroomId,
        req.clerkUser.id,
        req.organization?._id,
      );
    } catch (err) {
      return res
        .status(403)
        .json({ error: "Unauthorized access to target classroom" });
    }

    // Duplicate file document to target classroom (place at root, clear tags)
    const newFile = new FileModel({
      name: file.name,
      title: file.title,
      type: file.type,
      mimeType: file.mimeType,
      fileSize: file.fileSize,
      bucket: file.bucket,
      key: file.key,
      folder: null,
      tags: [],
      visibility: file.visibility === "student" ? "teachers" : file.visibility,
      userId: null,
      classroomId: targetClassroomId,
      organization: req.organization?._id,
      createdBy: req.clerkUser.id,
      updatedBy: req.clerkUser.id,
    });

    await newFile.save();
    res.status(201).json({ success: true, data: access.present(newFile) });
  } catch (error) {
    console.error("Error copying file:", error);
    res.status(500).json({ error: error.message });
  }
};
