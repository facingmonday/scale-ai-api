import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import BasicLayout from "../../../components/Layouts/BasicLayout";
import profileService from "../../../services/profile";
import { useAuth } from "../../../context/AuthContext";
import { Controller, FormProvider, useForm, useWatch } from "react-hook-form";
import type { Profile as ProfileModel } from "../../../types/profile";
import { useGlobalContext } from "../../../context/GlobalContext";
import { unwrap, formatCurrency } from "../../../components/dashboard/utils";
import { getErrorMessage } from "../../../utils";
import AITextField from "../../../components/AIComponents/AITextField";
import Image from "../../../components/AIComponents/Image/Image";
import LoadingOverlay from "@/components/LoadingOverlay";
import Alert from "../../../components/Alert";
import { getInitialStoreStudentId } from "../../../utils/storeProfileDefaults";

const STORE_FIELD_MAX = {
  studentId: 20,
  shopName: 80,
  storeDescription: 500,
} as const;

const Profile: React.FC = () => {
  const { activeClassroom } = useAuth();
  const globalContext = useGlobalContext();
  const navigate = useNavigate();
  const [profile, setStore] = useState<ProfileModel | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [hasRosterId, setHasRosterId] = useState(false);
  const [showValidationError, setShowValidationError] = useState(false);

  const classroomId = activeClassroom?._id ?? null;

  const form = useForm<{
    studentId: string;
    shopName: string;
    storeDescription: string;
    imageUrl?: string;
  }>({
    defaultValues: {
      studentId: "",
      shopName: "",
      storeDescription: "",
      imageUrl: "",
    },
    mode: "all",
  });

  const watchedImageUrl = useWatch({
    control: form.control,
    name: "imageUrl",
  });

  const fetchStore = useCallback(async () => {
    if (!classroomId) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      // Fetch profile
      const response = await profileService.getStudentStore(classroomId);
      const next = unwrap(response) as ProfileModel | null;
      const memberStudentId = response?.memberStudentId as string | undefined;
      setStore(next);

      setHasRosterId(Boolean(memberStudentId?.trim()));
      form.reset(
        {
          studentId: getInitialStoreStudentId(
            next,
            memberStudentId || activeClassroom?.studentId,
          ),
          shopName: next?.shopName || "",
          storeDescription: next?.storeDescription || "",
          imageUrl: next?.imageUrl || "",
        },
        { keepDirty: false },
      );
    } catch (err) {
      console.error("Failed to fetch profile:", err);
      setError("Failed to load profile");
    } finally {
      setIsLoading(false);
    }
  }, [form, classroomId, activeClassroom]);

  useEffect(() => {
    if (classroomId) {
      void fetchStore();
    }
  }, [classroomId, fetchStore]);

  const errorSummary = useMemo(() => {
    const out: string[] = [];
    const walk = (node: unknown, path: string[]) => {
      if (!node || typeof node !== "object") return;
      // RHF FieldError shape typically includes `message`
      if (
        "message" in (node as Record<string, unknown>) &&
        typeof (node as Record<string, unknown>).message === "string"
      ) {
        const msg = String((node as Record<string, unknown>).message);
        out.push(`${path.join(".")}: ${msg}`);
        return;
      }
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "ref" || k === "type") continue;
        walk(v, [...path, k]);
      }
    };
    walk(form.formState.errors, []);
    return out;
  }, [form.formState.errors]);

  const onSave = form.handleSubmit(
    async (values) => {
      if (!classroomId) return;
      const cid = classroomId;
      if (isSaving) return;

      setIsSaving(true);
      try {
        if (profile) {
          // Update existing profile
          await profileService.update(cid, {
            studentId: values.studentId.trim(),
            shopName: values.shopName.trim(),
            storeDescription: values.storeDescription.trim(),
            imageUrl: values.imageUrl,
          });
          globalContext?.showToast?.("Store updated successfully", "success");
        } else {
          // Create new profile
          await profileService.create({
            classroomId: cid,
            studentId: values.studentId.trim(),
            shopName: values.shopName.trim(),
            storeDescription: values.storeDescription.trim(),
            imageUrl: values.imageUrl,
          });
          globalContext?.showToast?.("Store created successfully", "success");
        }
        await fetchStore();
        // Navigate back to dashboard after successful save
        navigate("/");
      } catch (e) {
        console.error("Failed to save profile:", e);
        const errorMessage = getErrorMessage(e);
        globalContext?.showToast?.(errorMessage, "error");
      } finally {
        setIsSaving(false);
      }
    },
    () => {
      setShowValidationError(true);
      globalContext?.showToast?.("Please fix the highlighted fields.", "error");
    },
  );

  const disabled =
    activeClassroom?.lifecycle?.status === "closed" || !form.formState.isValid || isSaving;

  if (error && !profile) {
    return (
      <BasicLayout>
        <div className="page">
          <div className="container">
            <div className="card text-center">
              <p className="text-error mb-4">{error}</p>
              <button onClick={fetchStore} className="btn-teal">
                Try Again
              </button>
            </div>
          </div>
        </div>
      </BasicLayout>
    );
  }

  return (
    <BasicLayout>
      <LoadingOverlay loading={isLoading} />
      <div className="page">
        <div className="container">
          <fieldset disabled={activeClassroom?.lifecycle?.status==="closed"} className="min-w-0 border-0 p-0">
          <FormProvider {...form}>
            {(errorSummary.length > 0 ||
              (showValidationError && !form.formState.isValid)) && (
              <Alert
                variant="error"
                title="Please fix the form"
                message={
                  errorSummary.length > 0 ? (
                    <ul className="list-disc pl-5">
                      {errorSummary.slice(0, 8).map((m: string) => (
                        <li key={m}>{m}</li>
                      ))}
                      {errorSummary.length > 8 ? (
                        <li>…and {errorSummary.length - 8} more</li>
                      ) : null}
                    </ul>
                  ) : (
                    "Some fields are incomplete. Please review the form and try again."
                  )
                }
              />
            )}
            <div className="flex items-center justify-between mb-4">
              <h1 className="heading-xl">
                {profile ? "Edit Your Store" : "Create Your Store"}
              </h1>
              <div className="flex gap-2">
                <button
                  className="btn-outline"
                  onClick={() => navigate("/")}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className={`btn-teal ${disabled ? "btn-disabled" : ""}`}
                  onClick={() => {
                    setShowValidationError(false);
                    void onSave();
                  }}
                  type="button"
                  disabled={disabled}
                >
                  {isSaving
                    ? "Saving..."
                    : profile
                      ? "Save changes"
                      : "Create Your Store"}
                </button>
              </div>
            </div>

            <section className="card mb-4">
              <h2 className="heading-md">Starting capital</h2>
              <p className="my-2 text-3xl font-semibold text-brand-teal">
                {formatCurrency(activeClassroom?.startingCapital ?? 50000)}
              </p>
              <p className="text-sm text-text-muted">
                Everyone in this classroom starts with the same amount. Editing
                your store won’t change your balance or inventory.
              </p>
            </section>
            <div className="card mb-6">
              <h2 className="heading-md mb-4">Store details</h2>
              <div className="flex flex-col gap-4 sm:flex-row">
                {/* Image on the left */}
                <div className="w-full sm:w-1/4">
                  <p className="label">Store logo (optional)</p>
                  <Image
                    src={
                      watchedImageUrl ||
                      (profile as { imageUrl?: string })?.imageUrl ||
                      ""
                    }
                    context={`Generate a logo for the store with the name: ${form.watch(
                      "shopName",
                    )} and the description: ${form.watch("storeDescription")}`}
                    onAccept={(imageUrl) => {
                      form.setValue("imageUrl", imageUrl, {
                        shouldDirty: true,
                      });
                    }}
                  />
                </div>
                <div className="flex flex-col gap-4 w-full sm:w-3/4">
                  {!hasRosterId && (
                    <div className="flex flex-col w-full">
                      <label className="label" htmlFor="student-id">
                        Student ID <span className="text-error">*</span>
                      </label>
                      <Controller
                        name="studentId"
                        control={form.control}
                        rules={{
                          required: "Student ID is required",
                          maxLength: {
                            value: STORE_FIELD_MAX.studentId,
                            message: `Student ID must be ${STORE_FIELD_MAX.studentId} characters or less`,
                          },
                          validate: (v) =>
                            v?.trim().length > 0 || "Student ID is required",
                        }}
                        render={({ field }) => (
                          <input
                            id="student-id"
                            type="text"
                            value={field.value}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                            className="input"
                            placeholder="Enter your student ID"
                            maxLength={STORE_FIELD_MAX.studentId}
                          />
                        )}
                      />
                      {form.formState.errors.studentId && (
                        <p className="text-error text-sm mt-1">
                          {form.formState.errors.studentId.message}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex flex-col w-full">
                    <Controller
                      name="shopName"
                      control={form.control}
                      rules={{
                        required: "Store name is required",
                        maxLength: {
                          value: STORE_FIELD_MAX.shopName,
                          message: `Store name must be ${STORE_FIELD_MAX.shopName} characters or less`,
                        },
                        validate: (v) =>
                          v?.trim().length > 0 || "Store name is required",
                      }}
                      render={({ field }) => (
                        <AITextField
                          id="shop-name"
                          label="Store name"
                          onChange={field.onChange}
                          value={field.value}
                          prompt="Generate a store name"
                          promptMode="modal"
                          maxLength={STORE_FIELD_MAX.shopName}
                        />
                      )}
                    />
                    {form.formState.errors.shopName && (
                      <p className="text-error text-sm mt-1">
                        {form.formState.errors.shopName.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <Controller
                      name="storeDescription"
                      control={form.control}
                      rules={{
                        validate: (value) =>
                          Boolean(value.trim()) ||
                          "Store description is required",
                        maxLength: {
                          value: STORE_FIELD_MAX.storeDescription,
                          message: `Store description must be ${STORE_FIELD_MAX.storeDescription} characters or less`,
                        },
                      }}
                      render={({ field }) => (
                        <AITextField
                          id="profile-description"
                          label="Store description"
                          onChange={field.onChange}
                          value={field.value}
                          prompt={`Generate a store description for this store name: ${form.getValues(
                            "shopName",
                          )}`}
                          promptMode="modal"
                          multiline
                          rows={4}
                          maxLength={STORE_FIELD_MAX.storeDescription}
                        />
                      )}
                    />
                    {form.formState.errors.storeDescription && (
                      <p className="text-error text-sm mt-1">
                        {form.formState.errors.storeDescription.message}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {profile && (
              <div className="card">
                <div className="flex flex-col gap-2">
                  <div>
                    <p className="text-text-muted text-xs font-medium mb-1">
                      Profile ID
                    </p>
                    <p className="text-text-muted text-sm">{profile._id}</p>
                  </div>
                  {profile.createdDate && (
                    <div>
                      <p className="text-text-muted text-xs font-medium mb-1">
                        Created
                      </p>
                      <p className="text-text-muted text-sm">
                        {new Date(profile.createdDate).toLocaleString()}
                      </p>
                    </div>
                  )}
                  {profile.updatedDate && (
                    <div>
                      <p className="text-text-muted text-xs font-medium mb-1">
                        Last Updated
                      </p>
                      <p className="text-text-muted text-sm">
                        {new Date(profile.updatedDate).toLocaleString()}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </FormProvider></fieldset>
        </div>
      </div>
    </BasicLayout>
  );
};

export default Profile;
