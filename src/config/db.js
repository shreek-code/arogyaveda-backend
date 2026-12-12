const mongoose=require('mongoose');
module.exports=async function connectDB(uri=process.env.MONGO_URI){return mongoose.connect(uri)};
