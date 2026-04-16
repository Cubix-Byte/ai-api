import mongoose, { Document as MongooseDocument, Schema } from "mongoose";

export interface IDocument extends MongooseDocument {
  title: string;
  content: string;
  originalFileName: string;
  fileType: string;
  fileSize: number;
  extractedText: string;
  processing: boolean;
  processed: boolean;
  tags: string[];
  collectionName: string;
  totalChunks: number;
  teacherId: mongoose.Types.ObjectId;
  classId?: mongoose.Types.ObjectId;
  batchId?: mongoose.Types.ObjectId;
  createdBy: mongoose.Types.ObjectId;
  metadata?: {
    fileType?: string;
    chunksCount?: number;
    vectorStoreNamespace?: string;
    questionCache?: Record<string, any>;
    [key: string]: any;
  };
  isActive: boolean;
  isDeleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const DocumentSchema = new Schema<IDocument>(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    content: {
      type: String,
      required: true,
    },
    originalFileName: {
      type: String,
      required: true,
    },
    fileType: {
      type: String,
      required: true,
    },
    fileSize: {
      type: Number,
      required: true,
    },
    extractedText: {
      type: String,
      required: true,
    },
    processing: {
      type: Boolean,
      default: false,
    },
    processed: {
      type: Boolean,
      default: false,
    },
    tags: [
      {
        type: String,
      },
    ],
    collectionName: {
      type: String,
      required: true,
      unique: true,
    },
    totalChunks: {
      type: Number,
      default: 0,
    },
    teacherId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "User",
    },
    classId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Class",
    },
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Batch",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "User",
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for better query performance
DocumentSchema.index({ teacherId: 1, isActive: 1, isDeleted: 1 });
DocumentSchema.index({ classId: 1, isActive: 1, isDeleted: 1 });
DocumentSchema.index({ batchId: 1, isActive: 1, isDeleted: 1 });
DocumentSchema.index({ collectionName: 1 });
DocumentSchema.index({ originalFileName: 1, teacherId: 1 });

export const DocumentModel = mongoose.model<IDocument>(
  "Document",
  DocumentSchema
);
