import TokenHandler from "./base";
import { API_HOST, API_VERSION } from "../config";
import axios from "axios";

async function getAll() {
  const response = await axios.get(`${API_HOST}/${API_VERSION}/organizations`, {
    headers: await TokenHandler.getHeaders(),
  });
  return response.data;
}

const organizationsService = {
  getAll,
};

export default organizationsService;
