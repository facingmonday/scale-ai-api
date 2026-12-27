const ClassroomTemplate = require("./classroomTemplate.model");
const Classroom = require("../classroom/classroom.model");
const VariableDefinition = require("../variableDefinition/variableDefinition.model");
const MetricDefinition = require("../metricDefinition/metricDefinition.model");

function setStartingCapital(payload, value) {
  if (value === undefined) return true;
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value*100))) return false;
  payload.startingCapital = require("../../lib/number-utils").round2(value);
  return true;
}

exports.updateCapital = async (req,res) => {
  const update = {};
  if (req.body?.startingCapital === undefined || !setStartingCapital(update,req.body.startingCapital)) {
    return res.status(400).json({error:"Invalid starting capital"});
  }
  try {
    const template = await ClassroomTemplate.findOneAndUpdate(
      {_id:req.params.templateId, organization:req.organization._id, isActive:true, sourceTemplateId:null, createdBy:req.clerkUser.id},
      {$set:{"payload.startingCapital":update.startingCapital, updatedBy:req.clerkUser.id}},
      {new:true}
    );
    if (!template) return res.status(404).json({error:"Template not found"});
    return res.json({success:true,data:template});
  } catch(error) {
    return res.status(error.name==="CastError"?400:500).json({error:error.message});
  }
};

async function buildTemplatePayloadFromClassroom({
  organizationId,
  classroomId,
  includeInactive,
}) {
  const classDoc = await Classroom.findOne({
    _id: classroomId,
    organization: organizationId,
  })
    .select("prompts startingCapital operatingDefaults cashRule")
    .lean();

  const defsQuery = {
    organization: organizationId,
    classroomId,
    ...(includeInactive === "true" ? {} : { isActive: true }),
  };
  const definitions = await VariableDefinition.find(defsQuery)
    .sort({ appliesTo: 1, label: 1 })
    .lean();

  const defsByAppliesTo = {
    profile: [],
    decision: [],
    challenge: [],
    outcome: [],
  };
  definitions.forEach((d) => {
    if (defsByAppliesTo[d.appliesTo]) defsByAppliesTo[d.appliesTo].push(d);
  });

  const metricDefs = await MetricDefinition.find({
    classroomId, organization: organizationId,
    ...(includeInactive === "true" ? {} : { isActive: true }),
  })
    .sort({ sortOrder: 1, label: 1 })
    .lean();

  return {
    prompts:
      Array.isArray(classDoc?.prompts) && classDoc.prompts.length > 0
        ? classDoc.prompts
        : ClassroomTemplate.getDefaultClassroomPrompts(),
    startingCapital: classDoc.startingCapital,
    cashRule: classDoc.cashRule,
    operatingDefaults: classDoc.operatingDefaults || {},
    variableDefinitionsByAppliesTo: defsByAppliesTo,
    metricDefinitions: metricDefs.map((md) => ({
      key: md.key,
      label: md.label,
      description: md.description || "",
      dataType: md.dataType,
      format: md.format,
      aiPromptRule: md.aiPromptRule || "",
      aggregation: md.aggregation,
      leaderboardSortDirection: md.leaderboardSortDirection,
      isPrimaryLeaderboardMetric: md.isPrimaryLeaderboardMetric,
      displayIn: md.displayIn,
      defaultInitialValue: md.defaultInitialValue,
      sortOrder: md.sortOrder || 0,
      isActive: md.isActive !== false,
    })),
  };
}

function validateTemplateVariableDefinition(appliesTo, def) {
  if (!def || typeof def !== "object") {
    throw new Error("definition is required");
  }
  if (!def.key) throw new Error("definition.key is required");
  if (!def.label) throw new Error("definition.label is required");
  if (!def.appliesTo) throw new Error("definition.appliesTo is required");
  if (def.appliesTo !== appliesTo) {
    throw new Error("definition.appliesTo must match appliesTo");
  }
  if (!def.dataType) throw new Error("definition.dataType is required");

  const validAppliesTo = [
    "profile",
    "challenge",
    "decision",
    "outcome",
  ];
  if (!validAppliesTo.includes(appliesTo)) {
    throw new Error(
      "appliesTo must be one of: profile, challenge, decision, outcome"
    );
  }

  const validDataTypes = ["number", "string", "boolean", "select"];
  if (!validDataTypes.includes(def.dataType)) {
    throw new Error("dataType must be one of: number, string, boolean, select");
  }

  const validCombinations = {
    number: ["number", "slider", "knob"],
    string: ["text", "dropdown", "selectbutton", "multiple-choice"],
    boolean: ["checkbox", "switch"],
    select: ["dropdown"],
  };

  if (
    def.inputType &&
    validCombinations[def.dataType] &&
    !validCombinations[def.dataType].includes(def.inputType)
  ) {
    throw new Error(
      `Invalid inputType "${def.inputType}" for dataType "${def.dataType}"`
    );
  }

  if (
    (def.dataType === "select" || def.inputType === "dropdown") &&
    (!Array.isArray(def.options) || def.options.length === 0)
  ) {
    throw new Error("Options are required for select/dropdown type");
  }
}

exports.listTemplates = async function (req, res) {
  try {
    const organizationId = req.organization._id;
    const { includeInactive } = req.query;

    const query = { organization: organizationId, isActive: true, ...ClassroomTemplate.visibleTo(req.clerkUser.id) };
    if (includeInactive === "true") delete query.isActive;

    const templates = await ClassroomTemplate.find(query)
      .select("_id key label description version isActive sourceTemplateId payload.startingCapital")
      .sort({ label: 1 });

    return res.json({ success: true, data: templates });
  } catch (error) {
    console.error("Error listing classroom templates:", error);
    return res.status(500).json({ error: error.message });
  }
};

exports.getTemplate = async function (req, res) {
  try {
    const organizationId = req.organization._id;
    const { templateId } = req.params;

    const template = await ClassroomTemplate.findOne({
      ...ClassroomTemplate.visibleTo(req.clerkUser.id),
      _id: templateId,
      organization: organizationId,
    });

    if (!template) {
      return res.status(404).json({ error: "Template not found" });
    }

    return res.json({ success: true, data: template });
  } catch (error) {
    console.error("Error fetching classroom template:", error);
    return res.status(500).json({ error: error.message });
  }
};

exports.addVariableDefinition = async function (req, res) {
  try {
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const { templateId } = req.params;
    const { appliesTo, definition } = req.body;

    if (!appliesTo) {
      return res.status(400).json({ error: "appliesTo is required" });
    }

    validateTemplateVariableDefinition(appliesTo, definition);

    const template = await ClassroomTemplate.findOne({
      sourceTemplateId:null, createdBy:clerkUserId,
      _id: templateId,
      organization: organizationId,
    });

    if (!template) {
      return res.status(404).json({ error: "Template not found" });
    }

    if (!template.payload || typeof template.payload !== "object") {
      template.payload = {};
    }
    if (
      !template.payload.variableDefinitionsByAppliesTo ||
      typeof template.payload.variableDefinitionsByAppliesTo !== "object"
    ) {
      template.payload.variableDefinitionsByAppliesTo = {};
    }

    const bucket =
      template.payload.variableDefinitionsByAppliesTo[appliesTo] || [];

    if (bucket.some((d) => d && d.key === definition.key)) {
      return res.status(409).json({
        error: `VariableDefinition with key "${definition.key}" already exists in this template for appliesTo="${appliesTo}"`,
      });
    }

    template.payload.variableDefinitionsByAppliesTo[appliesTo] = [
      ...bucket,
      {
        ...definition,
        isActive: definition.isActive !== false,
      },
    ];

    template.updatedBy = clerkUserId;
    await template.save();

    return res.status(201).json({
      success: true,
      message: "VariableDefinition added to template",
      data: template,
    });
  } catch (error) {
    console.error("Error adding VariableDefinition to template:", error);
    return res.status(400).json({ error: error.message });
  }
};

/**
 * Create a new template from a classroom snapshot
 * POST /v1/admin/classroom-templates/from-classroom?classroomId=...
 */
exports.createFromClassroom = async function (req, res) {
  try {
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const { classroomId, includeInactive } = req.query;
    const { key, label, description, isActive } = req.body || {};

    if (!classroomId) {
      return res
        .status(400)
        .json({ error: "classroomId query parameter is required" });
    }

    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId
    );

    const classroom = await Classroom.findById(classroomId).select("name");
    const finalKey =
      (key && String(key).trim()) ||
      `template_${classroomId}_${Date.now().toString(36)}`;
    const finalLabel =
      (label && String(label).trim()) ||
      `Template from ${classroom?.name || "Classroom"}`;

    const existingKey = await ClassroomTemplate.findOne({
      organization: organizationId,
      key: finalKey,
    }).select("_id");
    if (existingKey) {
      return res.status(409).json({
        error: `Template with key "${finalKey}" already exists`,
      });
    }

    const payload = await buildTemplatePayloadFromClassroom({
      organizationId,
      classroomId,
      includeInactive,
    });
    if (!setStartingCapital(payload, req.body?.startingCapital)) {
      return res.status(400).json({error:"Invalid starting capital"});
    }

    const template = new ClassroomTemplate({
      organization: organizationId,
      key: finalKey,
      label: finalLabel,
      description: description || "",
      isActive: isActive !== false,
      version: 1,
      sourceTemplateId: null,
      payload,
      createdBy: clerkUserId,
      updatedBy: clerkUserId,
    });

    await template.save();

    return res.status(201).json({
      success: true,
      message: "Template created from classroom",
      data: template,
    });
  } catch (error) {
    console.error("Error creating template from classroom:", error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Overwrite an existing org template (by key) from a classroom snapshot
 * PUT /v1/admin/classroom-templates/from-classroom?classroomId=...&key=...
 * If key is omitted, defaults to the org's default_supply_chain_101 template.
 */
exports.overwriteFromClassroom = async function (req, res) {
  try {
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const { classroomId, includeInactive, key } = req.query;

    if (!classroomId) {
      return res
        .status(400)
        .json({ error: "classroomId query parameter is required" });
    }

    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId
    );

    const templateKey =
      (key && String(key).trim()) || ClassroomTemplate.GLOBAL_DEFAULT_KEY;

    let template = await ClassroomTemplate.findOne({
      organization: organizationId,
      key: templateKey, sourceTemplateId:null, createdBy:clerkUserId,
    });

    // If missing (older orgs), create the default copy and retry (only for default key).
    if (!template && templateKey === ClassroomTemplate.GLOBAL_DEFAULT_KEY) {
      await ClassroomTemplate.copyGlobalToOrganization(
        organizationId,
        clerkUserId
      );
      template = await ClassroomTemplate.findOne({
        organization: organizationId,
        key: templateKey, sourceTemplateId:null, createdBy:clerkUserId,
      });
    }

    if (!template) {
      return res.status(404).json({ error: "Template not found" });
    }

    template.payload = await buildTemplatePayloadFromClassroom({
      organizationId,
      classroomId,
      includeInactive,
    });
    if (!setStartingCapital(template.payload, req.body?.startingCapital)) {
      return res.status(400).json({error:"Invalid starting capital"});
    }
    template.updatedBy = clerkUserId;
    await template.save();

    return res.json({
      success: true,
      message: "Template overwritten from classroom",
      data: template,
    });
  } catch (error) {
    console.error("Error overwriting template from classroom:", error);
    return res.status(500).json({ error: error.message });
  }
};

exports.importFromClass = async function (req, res) {
  try {
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const { templateId } = req.params;
    const { classroomId } = req.query;
    const { includeInactive } = req.query;

    if (!classroomId) {
      return res
        .status(400)
        .json({ error: "classroomId query parameter is required" });
    }

    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId
    );

    const template = await ClassroomTemplate.findOne({
      sourceTemplateId:null, createdBy:clerkUserId,
      _id: templateId,
      organization: organizationId,
    });

    if (!template) {
      return res.status(404).json({ error: "Template not found" });
    }

    template.payload = await buildTemplatePayloadFromClassroom({
      organizationId,
      classroomId,
      includeInactive,
    });
    if (!setStartingCapital(template.payload, req.body?.startingCapital)) {
      return res.status(400).json({error:"Invalid starting capital"});
    }
    template.updatedBy = clerkUserId;
    await template.save();

    return res.json({
      success: true,
      message: "Template imported from classroom",
      data: template,
    });
  } catch (error) {
    console.error("Error importing template from class:", error);
    return res.status(500).json({ error: error.message });
  }
};
