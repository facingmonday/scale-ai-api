const File = require("./files.model");
const { deleteFile } = require("../../lib/spaces");

// Platform support receives a synthetic admin role but has no teacher enrollment.
function assignedTeacher(req) {
  return !req.platform && req.classroomRole === "admin" && req.enrollment?.role === "admin" &&
    !req.enrollment.isRemoved && String(req.enrollment.classroomId) === String(req.activeClassroom._id) &&
    String(req.enrollment.organization) === String(req.organization._id) &&
    String(req.enrollment.userId) === String(req.user._id);
}

function visible(req) {
  const organization = req.organization._id;
  const query = {
    organization,
    classroomId:req.activeClassroom._id,
  };
  if (!assignedTeacher(req)) query.teachingTool = null;
  if (req.classroomRole !== "admin")
    query.$and = [
      {
        $or: [
          { visibility: "everyone" },
          { visibility: "student", userId: req.user._id },
          { createdBy: req.clerkUser.id },
        ],
      },
    ];
  return query;
}

function present(file) {
  const data = file.toObject ? file.toObject() : { ...file };
  data.downloadable = !!data.key;
  for (const field of ["key", "bucket", "url", "fileUrl", "anonymousKey", "standingsHash"]) delete data[field];
  if (data.payload?.gamma) {
    data.payload = { ...data.payload };
    delete data.payload.gamma;
  }
  return data;
}

async function remove(file) {
  const { deletedCount } = await File.deleteOne({
    _id: file._id,
    organization: file.organization,
  });
  if (!deletedCount || !file.key) return;
  // A copy can reference the same object from another Vault.
  if (await File.exists({ organization: file.organization, key: file.key }))
    return;
  try {
    await deleteFile(file.bucket || process.env.SPACES_BUCKET, file.key);
  } catch (err) {
    console.warn("Could not remove unreferenced Vault object", err.message);
  }
}

module.exports = { visible, present, remove, assignedTeacher };
