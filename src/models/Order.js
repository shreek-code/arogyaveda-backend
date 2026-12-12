const mongoose = require("mongoose");

const orderSchema = new mongoose.Schema(
  {
    orderNumber: {
      type: String,
      unique: true,
    },

    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    items: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
        },

        name: {
          type: String,
        },

        price: {
          type: Number,
        },

        quantity: {
          type: Number,
        },
      },
    ],

    subtotal: {
      type: Number,
    },

    shipping: {
      type: Number,
    },

    total: {
      type: Number,
    },

    address: {
      name: {
        type: String,
      },

      phone: {
        type: String,
      },

      line1: {
        type: String,
      },

      city: {
        type: String,
      },

      state: {
        type: String,
      },

      pincode: {
        type: String,
      },
    },

    paymentMethod: {
      type: String,
      default: "pay_on_delivery",
    },

    paymentStatus: {
      type: String,
      default: "pending",
    },

    status: {
      type: String,
      enum: ["placed", "confirmed", "packed", "shipped", "delivered", "cancelled"],
      default: "placed",
    },
  },
  {
    timestamps: true,
  },
);

orderSchema.pre("validate", function (next) {
  if (!this.orderNumber) {
    this.orderNumber = "ARV-" + Date.now().toString().slice(-8);
  }

  next();
});

module.exports = mongoose.model(
  "Order",
  orderSchema,
);
